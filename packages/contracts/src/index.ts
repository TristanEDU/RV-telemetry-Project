import { z } from 'zod';

export const sensorIds = [
  'oil_pressure',
  'coolant_temperature',
  'transmission_temperature',
  'oil_temperature',
  'chassis_voltage',
  'engine_rpm',
  'engine_running'
] as const;

export type SensorId = (typeof sensorIds)[number];

export const qualitySchema = z.enum(['good', 'stale', 'invalid', 'fault']);
export type TelemetryQuality = z.infer<typeof qualitySchema>;

export const telemetryFrameSchema = z.object({
  schemaVersion: z.literal(1),
  nodeId: z.string().min(1).max(64),
  sequence: z.number().int().nonnegative(),
  sensorId: z.enum(sensorIds),
  sourceUptimeMs: z.number().int().nonnegative().optional(),
  sourceTimestamp: z.string().datetime().optional(),
  value: z.number().finite(),
  unit: z.string().min(1).max(24),
  quality: qualitySchema,
  calibrationRevision: z.string().min(1).max(64)
});

export type TelemetryFrame = z.infer<typeof telemetryFrameSchema>;

export interface TelemetrySample extends TelemetryFrame {
  observedAt: string;
}

export interface SensorDefinition {
  id: SensorId;
  label: string;
  unit: string;
  warningLow?: number;
  criticalLow?: number;
  warningHigh?: number;
  criticalHigh?: number;
}

/** CRC-16/CCITT-FALSE used to reject corrupted serial frames. */
export function crc16Ccitt(input: string): number {
  let crc = 0xffff;
  for (let index = 0; index < input.length; index += 1) {
    crc ^= input.charCodeAt(index) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

export function encodeFrame(frame: TelemetryFrame): string {
  const payload = JSON.stringify(telemetryFrameSchema.parse(frame));
  const crc = crc16Ccitt(payload).toString(16).toUpperCase().padStart(4, '0');
  return `${payload}\t${crc}\n`;
}

export function decodeFrame(line: string): TelemetryFrame {
  const trimmed = line.trimEnd();
  const separator = trimmed.lastIndexOf('\t');
  if (separator <= 0) {
    throw new Error('Frame is missing its CRC separator.');
  }

  const payload = trimmed.slice(0, separator);
  const suppliedCrc = trimmed.slice(separator + 1).toUpperCase();
  if (!/^[0-9A-F]{4}$/.test(suppliedCrc)) {
    throw new Error('Frame CRC must be four hexadecimal characters.');
  }
  const expectedCrc = crc16Ccitt(payload).toString(16).toUpperCase().padStart(4, '0');
  if (suppliedCrc !== expectedCrc) {
    throw new Error('Frame CRC does not match its payload.');
  }

  return telemetryFrameSchema.parse(JSON.parse(payload));
}
