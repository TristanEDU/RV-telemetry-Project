import { describe, expect, it } from 'vitest';
import { decodeFrame, encodeFrame, type TelemetryFrame } from '../src/index.js';

const frame: TelemetryFrame = {
  schemaVersion: 1,
  nodeId: 'engine-sim-01',
  sequence: 3,
  sensorId: 'oil_pressure',
  sourceUptimeMs: 3000,
  value: 48.2,
  unit: 'psi',
  quality: 'good',
  calibrationRevision: 'sim-v1'
};

describe('serial frame contract', () => {
  it('round-trips a framed telemetry record', () => {
    expect(decodeFrame(encodeFrame(frame))).toEqual(frame);
  });

  it('rejects a corrupted payload', () => {
    expect(() => decodeFrame(`${encodeFrame(frame).replace('48.2', '49.2')}`)).toThrow(/CRC/);
  });
});
