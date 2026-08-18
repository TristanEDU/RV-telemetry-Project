import type { SensorDefinition } from '@rv/contracts';

export const sensorDefinitions: SensorDefinition[] = [
  { id: 'oil_pressure', label: 'Oil pressure', unit: 'psi', warningLow: 20, criticalLow: 10 },
  { id: 'coolant_temperature', label: 'Coolant', unit: 'F', warningHigh: 215, criticalHigh: 230 },
  { id: 'transmission_temperature', label: 'Transmission', unit: 'F', warningHigh: 220, criticalHigh: 240 },
  { id: 'oil_temperature', label: 'Oil temperature', unit: 'F', warningHigh: 245, criticalHigh: 265 },
  { id: 'chassis_voltage', label: 'Chassis voltage', unit: 'V', warningLow: 12.4, criticalLow: 11.9, warningHigh: 15.0, criticalHigh: 15.5 },
  { id: 'engine_rpm', label: 'Engine RPM', unit: 'rpm' },
  { id: 'engine_running', label: 'Engine running', unit: 'boolean' }
];

export const sensorDefinitionById = new Map(sensorDefinitions.map((definition) => [definition.id, definition]));

export type AlertSeverity = 'normal' | 'warning' | 'critical' | 'fault';

export function severityFor(definition: SensorDefinition, value: number, quality: string): AlertSeverity {
  if (quality !== 'good') return 'fault';
  if (
    (definition.criticalLow !== undefined && value <= definition.criticalLow) ||
    (definition.criticalHigh !== undefined && value >= definition.criticalHigh)
  ) return 'critical';
  if (
    (definition.warningLow !== undefined && value <= definition.warningLow) ||
    (definition.warningHigh !== undefined && value >= definition.warningHigh)
  ) return 'warning';
  return 'normal';
}
