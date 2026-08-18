import { useEffect, useMemo, useState } from 'react';
import type { SensorId } from '@rv/contracts';
import { Gauge as AnalogGauge } from './components/Gauge';
import { TrendChart } from './components/TrendChart';
import type { Alert, HistoryPoint, Reading } from './types';

type PresetId = 'classic' | 'glass' | 'data';

type Preferences = {
  active: PresetId;
  orders: Record<PresetId, SensorId[]>;
};

const presetIds: PresetId[] = ['classic', 'glass', 'data'];
const labels: Record<PresetId, string> = { classic: 'Classic', glass: 'Glass', data: 'Data' };
const storageKey = 'rv-drive-layouts-v2';

// The classic order deliberately follows the six-instrument reference panel.
const defaults: Record<PresetId, SensorId[]> = {
  classic: ['oil_temperature', 'oil_pressure', 'coolant_temperature', 'transmission_temperature', 'engine_rpm', 'chassis_voltage'],
  glass: ['oil_pressure', 'coolant_temperature', 'transmission_temperature', 'oil_temperature', 'chassis_voltage', 'engine_rpm'],
  data: ['oil_pressure', 'coolant_temperature', 'transmission_temperature', 'oil_temperature', 'chassis_voltage', 'engine_rpm']
};

function loadPreferences(): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? '');
    if (presetIds.includes(value.active) && presetIds.every((id) => Array.isArray(value.orders?.[id]) && value.orders[id].length === 6)) {
      return value as Preferences;
    }
  } catch {
    // A malformed preference must not stop the dashboard from rendering.
  }
  return { active: 'classic', orders: defaults };
}

export function DrivePresets({ readings, history, alerts, onActivePresetChange, goGarage, toggleSimulator, simulatorOpen }: {
  readings: Reading[];
  history: Record<string, HistoryPoint[]>;
  alerts: Alert[];
  onActivePresetChange: (preset: PresetId) => void;
  goGarage: () => void;
  toggleSimulator: () => void;
  simulatorOpen: boolean;
}) {
  const [prefs, setPrefs] = useState<Preferences>(loadPreferences);
  const [arrange, setArrange] = useState(false);
  const byId = useMemo(() => new Map(readings.map((reading) => [reading.sensorId, reading])), [readings]);
  const order = prefs.orders[prefs.active];

  useEffect(() => localStorage.setItem(storageKey, JSON.stringify(prefs)), [prefs]);
  useEffect(() => onActivePresetChange(prefs.active), [onActivePresetChange, prefs.active]);

  const cycle = () => setPrefs((current) => ({
    ...current,
    active: presetIds[(presetIds.indexOf(current.active) + 1) % presetIds.length]
  }));

  const move = (index: number, direction: number) => setPrefs((current) => {
    const nextOrder = [...current.orders[current.active]];
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= nextOrder.length) return current;
    [nextOrder[index], nextOrder[nextIndex]] = [nextOrder[nextIndex], nextOrder[index]];
    return { ...current, orders: { ...current.orders, [current.active]: nextOrder } };
  });

  return <div className={`drive-presets drive-preset-${prefs.active}`}>
    <section className="preset-bar">
      <span><b>{labels[prefs.active]}</b> preset · engine {byId.get('engine_running')?.value ? 'running' : 'stopped'}</span>
      <div>
        <button className="classic-garage" onClick={goGarage}>Garage</button>
        <button className="classic-simulator" onClick={toggleSimulator}>{simulatorOpen ? 'Close simulator' : 'Simulator'}</button>
        <button onClick={cycle}>Next: {labels[presetIds[(presetIds.indexOf(prefs.active) + 1) % presetIds.length]]}</button>
        <button onClick={() => setArrange(true)}>Arrange gauges</button>
      </div>
    </section>

    {prefs.active === 'classic' ? <ClassicCluster order={order} byId={byId} /> : null}
    {prefs.active === 'glass' ? <section className="glass-grid">{order.map((id) => <DigitalGauge key={id} reading={byId.get(id)} />)}</section> : null}
    {prefs.active === 'data' ? <>
      <section className="compact-grid">{order.map((id) => <CompactGauge key={id} reading={byId.get(id)} />)}</section>
      <section className="trend-grid">
        <TrendChart title="Coolant temperature" unit="F" points={history.coolant_temperature ?? []} />
        <TrendChart title="Transmission temperature" unit="F" points={history.transmission_temperature ?? []} />
        <TrendChart title="Oil pressure" unit="psi" points={history.oil_pressure ?? []} />
      </section>
      <section className="data-alerts"><b>Active alerts</b>{alerts.length ? alerts.map((alert) => <span key={alert.sensorId}>{alert.message}</span>) : <span>All monitored sensors nominal.</span>}</section>
    </> : null}

    {arrange ? <section className="arrange-sheet" role="dialog" aria-modal="true" aria-label="Arrange gauges">
      <div>
        <h2>Arrange {labels[prefs.active]} gauges</h2>
        {order.map((id, index) => <p key={id}>
          <span>{byId.get(id)?.label ?? id}{id === 'engine_rpm' && prefs.active === 'classic' ? ' · lower center dial' : ''}</span>
          <button onClick={() => move(index, -1)} disabled={!index} aria-label={`Move ${id} up`}>↑</button>
          <button onClick={() => move(index, 1)} disabled={index === order.length - 1} aria-label={`Move ${id} down`}>↓</button>
        </p>)}
        <button className="primary" onClick={() => setArrange(false)}>Done</button>
      </div>
    </section> : null}
  </div>;
}

function ClassicCluster({ order, byId }: { order: SensorId[]; byId: Map<string, Reading> }) {
  return <section className="classic-cluster" aria-label="Classic instrument cluster">
    {order.map((id) => <div className={id === 'engine_rpm' ? 'classic-rpm' : 'classic-dial'} key={id}><AnalogGauge reading={byId.get(id)} /></div>)}
  </section>;
}

function DigitalGauge({ reading }: { reading?: Reading }) {
  return <article className={`digital-gauge severity-${reading?.severity ?? 'normal'}`}>
    <span>{reading?.label ?? 'Waiting for data'}</span>
    <strong>{reading?.value.toFixed(reading?.sensorId === 'chassis_voltage' ? 1 : 0) ?? '—'} <small>{reading?.unit}</small></strong>
    <em>{reading?.quality ?? 'offline'}</em>
  </article>;
}

function CompactGauge({ reading }: { reading?: Reading }) {
  return <article className={`compact-gauge severity-${reading?.severity ?? 'normal'}`}>
    <span>{reading?.label ?? 'Waiting'}</span>
    <b>{reading?.value.toFixed(reading?.sensorId === 'chassis_voltage' ? 1 : 0) ?? '—'} {reading?.unit}</b>
  </article>;
}
