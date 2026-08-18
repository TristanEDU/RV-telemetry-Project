import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { SensorDefinition, TelemetrySample } from '@rv/contracts';
import type { AlertSeverity } from './sensors.js';

export interface LatestReading extends TelemetrySample {
  label: string;
  severity: AlertSeverity;
}

export interface AlertRecord {
  sensorId: string;
  severity: AlertSeverity;
  value: number;
  unit: string;
  observedAt: string;
  message: string;
}

export interface RuntimeSession {
  id: number;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  evidence: string;
  confidence: string;
}

export class TelemetryDatabase {
  readonly sqlite: Database.Database;

  constructor(databasePath: string) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.sqlite = new Database(databasePath);
    this.sqlite.pragma('journal_mode = WAL');
    this.sqlite.pragma('foreign_keys = ON');
    this.migrate();
  }

  close(): void {
    this.sqlite.close();
  }

  private migrate(): void {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY, last_seen_at TEXT NOT NULL, status TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sensor_definitions (
        id TEXT PRIMARY KEY, label TEXT NOT NULL, unit TEXT NOT NULL,
        warning_low REAL, critical_low REAL, warning_high REAL, critical_high REAL
      );
      CREATE TABLE IF NOT EXISTS telemetry_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT, node_id TEXT NOT NULL, sequence INTEGER NOT NULL,
        sensor_id TEXT NOT NULL, observed_at TEXT NOT NULL, source_timestamp TEXT,
        source_uptime_ms INTEGER, source_identity TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL, quality TEXT NOT NULL,
        calibration_revision TEXT NOT NULL, UNIQUE(node_id, sequence, sensor_id, source_identity)
      );
      CREATE INDEX IF NOT EXISTS telemetry_sensor_observed ON telemetry_samples(sensor_id, observed_at);
      CREATE TABLE IF NOT EXISTS telemetry_latest (
        sensor_id TEXT PRIMARY KEY, node_id TEXT NOT NULL, sequence INTEGER NOT NULL,
        observed_at TEXT NOT NULL, source_timestamp TEXT, source_uptime_ms INTEGER,
        value REAL NOT NULL, unit TEXT NOT NULL, quality TEXT NOT NULL, calibration_revision TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS telemetry_rollups (
        interval TEXT NOT NULL, bucket_at TEXT NOT NULL, sensor_id TEXT NOT NULL,
        sample_count INTEGER NOT NULL, minimum REAL NOT NULL, maximum REAL NOT NULL, average REAL NOT NULL,
        PRIMARY KEY(interval, bucket_at, sensor_id)
      );
      CREATE TABLE IF NOT EXISTS alert_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, sensor_id TEXT NOT NULL, severity TEXT NOT NULL,
        value REAL NOT NULL, unit TEXT NOT NULL, observed_at TEXT NOT NULL, message TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS alert_state (
        sensor_id TEXT PRIMARY KEY, severity TEXT NOT NULL, value REAL NOT NULL,
        unit TEXT NOT NULL, observed_at TEXT NOT NULL, message TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runtime_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, ended_at TEXT,
        duration_seconds INTEGER, evidence TEXT NOT NULL, confidence TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runtime_state (
        id INTEGER PRIMARY KEY CHECK (id = 1), engine_state TEXT NOT NULL,
        running_candidate_at TEXT, stopped_candidate_at TEXT, active_session_id INTEGER
      );
      CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS service_records (id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id TEXT NOT NULL, component TEXT, service_type TEXT NOT NULL, occurred_at TEXT NOT NULL, odometer REAL, generator_hours REAL, engine_hours REAL, work_performed TEXT NOT NULL, outcome TEXT, follow_up TEXT, status TEXT NOT NULL DEFAULT 'complete', created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS repair_records (id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id TEXT NOT NULL, component TEXT, title TEXT NOT NULL, symptom TEXT NOT NULL, diagnosis TEXT, work_performed TEXT, outcome TEXT, status TEXT NOT NULL, occurred_at TEXT NOT NULL, odometer REAL, generator_hours REAL, follow_up TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS purchase_records (id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id TEXT NOT NULL, vendor TEXT, purchased_at TEXT NOT NULL, receipt_total REAL, reported_total REAL, notes TEXT, review_status TEXT NOT NULL DEFAULT 'needs_review', created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS purchase_line_items (id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_id INTEGER NOT NULL, item_name TEXT NOT NULL, part_number TEXT, quantity REAL NOT NULL, unit TEXT NOT NULL, unit_cost REAL, disposition TEXT NOT NULL, storage_location TEXT, FOREIGN KEY(purchase_id) REFERENCES purchase_records(id));
      CREATE TABLE IF NOT EXISTS inventory_items (id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id TEXT NOT NULL, name TEXT NOT NULL, part_number TEXT, unit TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 0, storage_location TEXT, low_threshold REAL NOT NULL DEFAULT 0, UNIQUE(asset_id, name, part_number));
      CREATE TABLE IF NOT EXISTS inventory_movements (id INTEGER PRIMARY KEY AUTOINCREMENT, inventory_item_id INTEGER NOT NULL, quantity_delta REAL NOT NULL, reason TEXT NOT NULL, related_type TEXT, related_id INTEGER, occurred_at TEXT NOT NULL, FOREIGN KEY(inventory_item_id) REFERENCES inventory_items(id));
      CREATE TABLE IF NOT EXISTS receipts (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor TEXT, occurred_at TEXT, total REAL, stored_name TEXT, original_name TEXT, mime_type TEXT, checksum TEXT, review_status TEXT NOT NULL DEFAULT 'needs_review', created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipt_allocations (id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_id INTEGER NOT NULL, record_type TEXT NOT NULL, record_id INTEGER NOT NULL, amount REAL NOT NULL, FOREIGN KEY(receipt_id) REFERENCES receipts(id));
      CREATE TABLE IF NOT EXISTS fuel_fills (id INTEGER PRIMARY KEY AUTOINCREMENT, filled_at TEXT NOT NULL, odometer REAL NOT NULL, gallons REAL NOT NULL, total REAL NOT NULL, vendor TEXT, grade TEXT, notes TEXT, receipt_id INTEGER, created_at TEXT NOT NULL, FOREIGN KEY(receipt_id) REFERENCES receipts(id));
      CREATE TABLE IF NOT EXISTS attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, record_type TEXT NOT NULL, record_id INTEGER NOT NULL, stored_name TEXT NOT NULL, original_name TEXT NOT NULL, mime_type TEXT, checksum TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS maintenance_intervals (id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id TEXT NOT NULL, title TEXT NOT NULL, component TEXT, due_date TEXT, due_odometer REAL, due_engine_hours REAL, due_generator_hours REAL, status TEXT NOT NULL DEFAULT 'open', notes TEXT);
    `);
    this.migrateTelemetrySampleIdentity();
    this.sqlite.prepare(`INSERT OR IGNORE INTO runtime_state (id, engine_state) VALUES (1, 'stopped')`).run();
    this.sqlite.prepare(`INSERT OR IGNORE INTO assets (id, name, kind) VALUES ('coach', 'Holiday Rambler Coach', 'coach'), ('generator', 'Onan Generator', 'generator')`).run();
  }

  private migrateTelemetrySampleIdentity(): void {
    const columns = this.sqlite.prepare(`PRAGMA table_info(telemetry_samples)`).all() as { name: string }[];
    if (columns.some((column) => column.name === 'source_identity')) return;

    this.sqlite.transaction(() => {
      this.sqlite.exec(`
        CREATE TABLE telemetry_samples_rebuilt (
          id INTEGER PRIMARY KEY AUTOINCREMENT, node_id TEXT NOT NULL, sequence INTEGER NOT NULL,
          sensor_id TEXT NOT NULL, observed_at TEXT NOT NULL, source_timestamp TEXT,
          source_uptime_ms INTEGER, source_identity TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL, quality TEXT NOT NULL,
          calibration_revision TEXT NOT NULL, UNIQUE(node_id, sequence, sensor_id, source_identity)
        );
        INSERT INTO telemetry_samples_rebuilt (
          id, node_id, sequence, sensor_id, observed_at, source_timestamp, source_uptime_ms, source_identity,
          value, unit, quality, calibration_revision
        ) SELECT
          id, node_id, sequence, sensor_id, observed_at, source_timestamp, source_uptime_ms,
          CASE
            WHEN source_timestamp IS NOT NULL THEN 'timestamp:' || source_timestamp
            WHEN source_uptime_ms IS NOT NULL THEN 'uptime:' || source_uptime_ms
            ELSE 'legacy:' || observed_at
          END,
          value, unit, quality, calibration_revision
        FROM telemetry_samples;
        DROP TABLE telemetry_samples;
        ALTER TABLE telemetry_samples_rebuilt RENAME TO telemetry_samples;
        CREATE INDEX telemetry_sensor_observed ON telemetry_samples(sensor_id, observed_at);
      `);
    })();
  }

  seedSensorDefinitions(definitions: SensorDefinition[]): void {
    const insert = this.sqlite.prepare(`
      INSERT INTO sensor_definitions (id, label, unit, warning_low, critical_low, warning_high, critical_high)
      VALUES (@id, @label, @unit, @warningLow, @criticalLow, @warningHigh, @criticalHigh)
      ON CONFLICT(id) DO UPDATE SET label=excluded.label, unit=excluded.unit, warning_low=excluded.warning_low,
        critical_low=excluded.critical_low, warning_high=excluded.warning_high, critical_high=excluded.critical_high
    `);
    const transaction = this.sqlite.transaction(() => definitions.forEach((definition) => insert.run({
      ...definition,
      warningLow: definition.warningLow ?? null,
      criticalLow: definition.criticalLow ?? null,
      warningHigh: definition.warningHigh ?? null,
      criticalHigh: definition.criticalHigh ?? null
    })));
    transaction();
  }

  insertSample(sample: TelemetrySample): boolean {
    const databaseSample = {
      ...sample,
      sourceTimestamp: sample.sourceTimestamp ?? null,
      sourceUptimeMs: sample.sourceUptimeMs ?? null,
      sourceIdentity: sample.sourceTimestamp
        ? `timestamp:${sample.sourceTimestamp}`
        : sample.sourceUptimeMs !== undefined
          ? `uptime:${sample.sourceUptimeMs}`
          : `observed:${sample.observedAt}`
    };
    const result = this.sqlite.prepare(`
      INSERT OR IGNORE INTO telemetry_samples (
        node_id, sequence, sensor_id, observed_at, source_timestamp, source_uptime_ms, source_identity, value, unit, quality, calibration_revision
      ) VALUES (@nodeId, @sequence, @sensorId, @observedAt, @sourceTimestamp, @sourceUptimeMs, @sourceIdentity, @value, @unit, @quality, @calibrationRevision)
    `).run(databaseSample);
    if (result.changes === 0) return false;

    this.sqlite.prepare(`INSERT INTO nodes (id, last_seen_at, status) VALUES (?, ?, 'online')
      ON CONFLICT(id) DO UPDATE SET last_seen_at=excluded.last_seen_at, status='online'`).run(sample.nodeId, sample.observedAt);
    this.sqlite.prepare(`
      INSERT INTO telemetry_latest (sensor_id, node_id, sequence, observed_at, source_timestamp, source_uptime_ms, value, unit, quality, calibration_revision)
      VALUES (@sensorId, @nodeId, @sequence, @observedAt, @sourceTimestamp, @sourceUptimeMs, @value, @unit, @quality, @calibrationRevision)
      ON CONFLICT(sensor_id) DO UPDATE SET node_id=excluded.node_id, sequence=excluded.sequence, observed_at=excluded.observed_at,
        source_timestamp=excluded.source_timestamp, source_uptime_ms=excluded.source_uptime_ms, value=excluded.value,
        unit=excluded.unit, quality=excluded.quality, calibration_revision=excluded.calibration_revision
    `).run(databaseSample);
    this.updateRollup(sample, 'minute', sample.observedAt.slice(0, 16) + ':00.000Z');
    this.updateRollup(sample, 'hour', sample.observedAt.slice(0, 13) + ':00:00.000Z');
    return true;
  }

  private updateRollup(sample: TelemetrySample, interval: 'minute' | 'hour', bucketAt: string): void {
    this.sqlite.prepare(`
      INSERT INTO telemetry_rollups (interval, bucket_at, sensor_id, sample_count, minimum, maximum, average)
      VALUES (?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(interval, bucket_at, sensor_id) DO UPDATE SET
        average=((telemetry_rollups.average * telemetry_rollups.sample_count) + excluded.average) / (telemetry_rollups.sample_count + 1),
        minimum=MIN(telemetry_rollups.minimum, excluded.minimum), maximum=MAX(telemetry_rollups.maximum, excluded.maximum),
        sample_count=telemetry_rollups.sample_count + 1
    `).run(interval, bucketAt, sample.sensorId, sample.value, sample.value, sample.value);
  }

  latestReadings(): LatestReading[] {
    return this.sqlite.prepare(`
      SELECT l.sensor_id AS sensorId, l.node_id AS nodeId, l.sequence, l.observed_at AS observedAt,
        l.source_timestamp AS sourceTimestamp, l.source_uptime_ms AS sourceUptimeMs, l.value, l.unit, l.quality,
        l.calibration_revision AS calibrationRevision, d.label, COALESCE(s.severity, 'normal') AS severity
      FROM telemetry_latest l JOIN sensor_definitions d ON d.id=l.sensor_id
      LEFT JOIN alert_state s ON s.sensor_id=l.sensor_id ORDER BY d.rowid
    `).all() as LatestReading[];
  }

  history(sensorId: string, from: string, to: string, interval: 'raw' | 'minute' | 'hour') {
    if (interval === 'raw') {
      return this.sqlite.prepare(`SELECT observed_at AS observedAt, value, unit, quality FROM telemetry_samples
        WHERE sensor_id=? AND observed_at BETWEEN ? AND ? ORDER BY observed_at`).all(sensorId, from, to);
    }
    return this.sqlite.prepare(`SELECT bucket_at AS observedAt, average, minimum, maximum, sample_count AS sampleCount
      FROM telemetry_rollups WHERE sensor_id=? AND interval=? AND bucket_at BETWEEN ? AND ? ORDER BY bucket_at`).all(sensorId, interval, from, to);
  }

  exportCsv(from: string, to: string): string {
    const rows = this.sqlite.prepare(`SELECT observed_at, node_id, sequence, sensor_id, value, unit, quality, calibration_revision
      FROM telemetry_samples WHERE observed_at BETWEEN ? AND ? ORDER BY observed_at, sensor_id`).all(from, to) as Record<string, unknown>[];
    const columns = ['observed_at', 'node_id', 'sequence', 'sensor_id', 'value', 'unit', 'quality', 'calibration_revision'];
    const escape = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    return [columns.join(','), ...rows.map((row) => columns.map((column) => escape(row[column])).join(','))].join('\n');
  }

  currentAlert(sensorId: string): AlertRecord | undefined {
    return this.sqlite.prepare(`SELECT sensor_id AS sensorId, severity, value, unit, observed_at AS observedAt, message
      FROM alert_state WHERE sensor_id=?`).get(sensorId) as AlertRecord | undefined;
  }

  setAlert(alert: AlertRecord): void {
    this.sqlite.prepare(`INSERT INTO alert_state (sensor_id, severity, value, unit, observed_at, message)
      VALUES (@sensorId, @severity, @value, @unit, @observedAt, @message)
      ON CONFLICT(sensor_id) DO UPDATE SET severity=excluded.severity, value=excluded.value, unit=excluded.unit,
        observed_at=excluded.observed_at, message=excluded.message`).run(alert);
    this.sqlite.prepare(`INSERT INTO alert_events (sensor_id, severity, value, unit, observed_at, message)
      VALUES (@sensorId, @severity, @value, @unit, @observedAt, @message)`).run(alert);
  }

  alerts(): AlertRecord[] {
    return this.sqlite.prepare(`SELECT sensor_id AS sensorId, severity, value, unit, observed_at AS observedAt, message
      FROM alert_state WHERE severity != 'normal' ORDER BY CASE severity WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END`).all() as AlertRecord[];
  }

  runtimeState(): { engineState: string; runningCandidateAt: string | null; stoppedCandidateAt: string | null; activeSessionId: number | null } {
    return this.sqlite.prepare(`SELECT engine_state AS engineState, running_candidate_at AS runningCandidateAt,
      stopped_candidate_at AS stoppedCandidateAt, active_session_id AS activeSessionId FROM runtime_state WHERE id=1`).get() as { engineState: string; runningCandidateAt: string | null; stoppedCandidateAt: string | null; activeSessionId: number | null };
  }

  updateRuntimeState(state: { engineState: string; runningCandidateAt: string | null; stoppedCandidateAt: string | null; activeSessionId: number | null }): void {
    this.sqlite.prepare(`UPDATE runtime_state SET engine_state=@engineState, running_candidate_at=@runningCandidateAt,
      stopped_candidate_at=@stoppedCandidateAt, active_session_id=@activeSessionId WHERE id=1`).run(state);
  }

  beginRuntime(startedAt: string): number {
    const result = this.sqlite.prepare(`INSERT INTO runtime_sessions (started_at, evidence, confidence) VALUES (?, 'RPM >= 400 for 10 seconds', 'simulated')`).run(startedAt);
    return Number(result.lastInsertRowid);
  }

  endRuntime(id: number, endedAt: string): void {
    this.sqlite.prepare(`UPDATE runtime_sessions SET ended_at=?, duration_seconds=CAST((julianday(?) - julianday(started_at)) * 86400 AS INTEGER)
      WHERE id=?`).run(endedAt, endedAt, id);
  }

  runtimeSessions(): RuntimeSession[] {
    return this.sqlite.prepare(`SELECT id, started_at AS startedAt, ended_at AS endedAt, duration_seconds AS durationSeconds, evidence, confidence
      FROM runtime_sessions ORDER BY id DESC LIMIT 20`).all() as RuntimeSession[];
  }
}
