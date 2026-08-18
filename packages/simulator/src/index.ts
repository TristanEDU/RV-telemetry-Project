import { EventEmitter } from 'node:events';
import { encodeFrame, type SensorId, type TelemetryFrame, type TelemetryQuality } from '@rv/contracts';

export const simulatorScenarios = [
  'nominal',
  'warmup',
  'climb',
  'low-oil-pressure',
  'sensor-disconnect',
  'node-restart'
] as const;

export type SimulatorScenario = (typeof simulatorScenarios)[number];

interface Reading {
  sensorId: SensorId;
  value: number;
  unit: string;
  quality?: TelemetryQuality;
}

export interface SimulatorState {
  scenario: SimulatorScenario;
  sequence: number;
  uptimeMs: number;
  running: boolean;
}

export class EngineSimulator extends EventEmitter {
  private interval: NodeJS.Timeout | undefined;
  private startedAt = Date.now();
  private sequence = 0;
  private tick = 0;
  private scenario: SimulatorScenario = 'nominal';

  start(intervalMs = 1000): void {
    if (this.interval) return;
    this.emitFrames();
    this.interval = setInterval(() => this.emitFrames(), intervalMs);
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = undefined;
  }

  setScenario(scenario: SimulatorScenario): SimulatorState {
    if (!simulatorScenarios.includes(scenario)) throw new Error(`Unknown simulator scenario: ${scenario}`);
    this.scenario = scenario;
    this.tick = 0;
    if (scenario === 'node-restart') {
      this.sequence = 0;
      this.startedAt = Date.now();
    }
    // A simulator control is expected to change the visible readings immediately,
    // rather than waiting for the next one-second timer interval.
    this.emitFrames();
    return this.state();
  }

  state(): SimulatorState {
    return {
      scenario: this.scenario,
      sequence: this.sequence,
      uptimeMs: Date.now() - this.startedAt,
      running: Boolean(this.interval)
    };
  }

  private emitFrames(): void {
    this.tick += 1;
    this.sequence += 1;
    const readings = scenarioReadings(this.scenario, this.tick);
    for (const reading of readings) {
      const frame: TelemetryFrame = {
        schemaVersion: 1,
        nodeId: 'engine-sim-01',
        sequence: this.sequence,
        sensorId: reading.sensorId,
        sourceTimestamp: new Date().toISOString(),
        sourceUptimeMs: Date.now() - this.startedAt,
        value: Math.round(reading.value * 10) / 10,
        unit: reading.unit,
        quality: reading.quality ?? 'good',
        calibrationRevision: 'sim-v1'
      };
      this.emit('frame', encodeFrame(frame));
    }
    this.emit('state', this.state());
  }
}

function scenarioReadings(scenario: SimulatorScenario, tick: number): Reading[] {
  const drift = Math.sin(tick / 3);
  let coolant = 194 + drift * 2;
  let transmission = 178 + drift * 2;
  let oil = 206 + drift * 2;
  let pressure = 46 + drift * 2;
  let voltage = 14.1 + drift * 0.1;
  let rpm = 2100 + drift * 120;
  let coolantQuality: TelemetryQuality = 'good';

  if (scenario === 'warmup') {
    coolant = Math.min(194, 115 + tick * 3.5);
    transmission = Math.min(178, 95 + tick * 3);
    oil = Math.min(206, 120 + tick * 4);
    pressure = 56;
    rpm = 1050;
  }
  if (scenario === 'climb') {
    coolant = 205 + tick * 0.7;
    transmission = 212 + tick * 1.2;
    oil = 224 + tick * 0.8;
    pressure = 39;
    rpm = 3100;
  }
  if (scenario === 'low-oil-pressure') {
    pressure = Math.max(4, 36 - tick * 4);
    rpm = 1800;
  }
  if (scenario === 'sensor-disconnect') {
    coolantQuality = 'fault';
    coolant = 0;
  }
  if (scenario === 'node-restart') {
    rpm = tick < 4 ? 0 : 1900;
    pressure = tick < 4 ? 0 : 45;
    voltage = tick < 4 ? 12.4 : 14.1;
  }

  return [
    { sensorId: 'oil_pressure', value: pressure, unit: 'psi' },
    { sensorId: 'coolant_temperature', value: coolant, unit: 'F', quality: coolantQuality },
    { sensorId: 'transmission_temperature', value: transmission, unit: 'F' },
    { sensorId: 'oil_temperature', value: oil, unit: 'F' },
    { sensorId: 'chassis_voltage', value: voltage, unit: 'V' },
    { sensorId: 'engine_rpm', value: rpm, unit: 'rpm' },
    { sensorId: 'engine_running', value: rpm >= 400 ? 1 : 0, unit: 'boolean' }
  ];
}
