import type { SensorId, TelemetryQuality } from '@rv/contracts';

export type Severity = 'normal' | 'warning' | 'critical' | 'fault';

export interface Reading {
  sensorId: SensorId;
  nodeId: string;
  sequence: number;
  observedAt: string;
  sourceTimestamp?: string;
  sourceUptimeMs?: number;
  value: number;
  unit: string;
  quality: TelemetryQuality;
  calibrationRevision: string;
  label: string;
  severity: Severity;
}

export interface Alert {
  sensorId: SensorId;
  severity: Severity;
  value: number;
  unit: string;
  observedAt: string;
  message: string;
}

export interface HistoryPoint {
  observedAt: string;
  value?: number;
  average?: number;
  minimum?: number;
  maximum?: number;
}
