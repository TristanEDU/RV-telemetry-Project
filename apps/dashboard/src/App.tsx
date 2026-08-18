import { useEffect, useMemo, useRef, useState } from 'react';
import { DrivePresets } from './DrivePresets';
import { Garage } from './Garage';
import type { Alert, HistoryPoint, Reading } from './types';
import './styles.css';

const driveSensorOrder = ['oil_pressure', 'coolant_temperature', 'transmission_temperature', 'oil_temperature', 'chassis_voltage', 'engine_rpm'] as const satisfies readonly Reading['sensorId'][];
const scenarios = ['nominal', 'warmup', 'climb', 'low-oil-pressure', 'sensor-disconnect', 'node-restart'];

export function App() {
  const [route, setRoute] = useState(() => location.hash.replace('#garage/', '').replace('#', '') || 'drive');
  const [readings, setReadings] = useState<Reading[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [scenario, setScenario] = useState('nominal');
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [history, setHistory] = useState<Record<string, HistoryPoint[]>>({});
  const [activePreset, setActivePreset] = useState<'classic' | 'glass' | 'data'>('classic');
  const [simulatorOpen, setSimulatorOpen] = useState(false);
  const audioContext = useRef<AudioContext | null>(null);

  useEffect(() => { const onHash = () => setRoute(location.hash.replace('#garage/', '').replace('#', '') || 'drive'); window.addEventListener('hashchange', onHash); return () => window.removeEventListener('hashchange', onHash); }, []);

  const criticalAlert = alerts.find((alert) => alert.severity === 'critical' || alert.severity === 'fault');
  const readingsById = useMemo(() => new Map(readings.map((reading) => [reading.sensorId, reading])), [readings]);

  useEffect(() => {
    const refresh = async () => {
      const [latestResponse, alertResponse] = await Promise.all([fetch('/api/telemetry/latest'), fetch('/api/alerts')]);
      setReadings((await latestResponse.json()).readings);
      setAlerts((await alertResponse.json()).alerts);
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data) as { type: string; payload: unknown };
      if (message.type === 'snapshot') {
        const payload = message.payload as { readings: Reading[]; alerts: Alert[]; simulator: { scenario: string } };
        setReadings(payload.readings); setAlerts(payload.alerts); setScenario(payload.simulator.scenario);
      }
      if (message.type === 'telemetry') {
        const sample = message.payload as Reading;
        setReadings((current) => {
          const existing = current.find((reading) => reading.sensorId === sample.sensorId);
          return existing
            ? current.map((reading) => reading.sensorId === sample.sensorId ? { ...reading, ...sample } : reading)
            : [...current, sample];
        });
      }
      if (message.type === 'alert') {
        const alert = message.payload as Alert;
        setAlerts((current) => alert.severity === 'normal'
          ? current.filter((item) => item.sensorId !== alert.sensorId)
          : [...current.filter((item) => item.sensorId !== alert.sensorId), alert]);
        setReadings((current) => current.map((reading) => reading.sensorId === alert.sensorId ? { ...reading, severity: alert.severity } : reading));
      }
      if (message.type === 'simulator') setScenario((message.payload as { scenario: string }).scenario);
    };
    return () => socket.close();
  }, []);

  useEffect(() => {
    const loadHistory = async () => {
      const from = new Date(Date.now() - 30 * 60_000).toISOString();
      const entries = await Promise.all(['coolant_temperature', 'transmission_temperature', 'oil_pressure'].map(async (sensorId) => {
        const response = await fetch(`/api/telemetry?sensorId=${sensorId}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(new Date().toISOString())}&interval=raw`);
        const payload = await response.json();
        return [sensorId, payload.samples as HistoryPoint[]] as const;
      }));
      setHistory(Object.fromEntries(entries));
    };
    void loadHistory();
    const interval = window.setInterval(() => void loadHistory(), 5000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (soundEnabled && criticalAlert) beep(audioContext);
  }, [criticalAlert, soundEnabled]);

  const chooseScenario = async (next: string) => {
    await fetch('/api/simulator/scenario', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scenario: next }) });
  };

  const enableSound = () => {
    audioContext.current ??= new AudioContext();
    setSoundEnabled(true);
    beep(audioContext);
  };

  if (route !== 'drive') return <Garage page={(route === 'garage' ? 'garage' : route) as any} goDrive={() => { location.hash = '#drive'; }} />;

  return (
    <main className={activePreset === 'classic' ? `drive-classic${simulatorOpen ? ' simulator-open' : ''}` : undefined}>
      <header className="topbar">
        <div><p className="eyebrow">1986 Holiday Rambler · bench simulator</p><h1>Drive telemetry</h1></div>
        <div className="drive-actions"><div className="status"><span className={`status-dot ${criticalAlert ? 'attention' : ''}`} />{criticalAlert ? 'Attention required' : 'System nominal'}</div><button className="nav-drive" onClick={() => { location.hash = '#garage'; }}>Garage</button></div>
      </header>
      <section className={`alert-banner ${criticalAlert ? 'visible' : ''}`} aria-live="assertive">
        {criticalAlert ? <><strong>{criticalAlert.severity.toUpperCase()}</strong><span>{criticalAlert.message}</span></> : <span>No critical simulated alerts.</span>}
        <button onClick={enableSound}>{soundEnabled ? 'Sound enabled' : 'Enable sound'}</button>
      </section>
      <DrivePresets
        readings={readings}
        history={history}
        alerts={alerts}
        onActivePresetChange={setActivePreset}
        goGarage={() => { location.hash = '#garage'; }}
        toggleSimulator={() => setSimulatorOpen((open) => !open)}
        simulatorOpen={simulatorOpen}
      />
      <section className="simulator-panel" aria-label="Simulator controls">
        <div><p className="eyebrow">Developer controls</p><h2>Engine-node simulator</h2><p>Uses the same CRC-framed payload contract planned for the RS-485 engine node.</p></div>
        <div className="scenario-buttons">{scenarios.map((item) => <button className={scenario === item ? 'selected' : ''} key={item} onClick={() => void chooseScenario(item)}>{item.replaceAll('-', ' ')}</button>)}</div>
        <a href={`/api/export.csv?from=${encodeURIComponent(new Date(Date.now() - 30 * 60_000).toISOString())}&to=${encodeURIComponent(new Date().toISOString())}`}>Export 30-minute CSV</a>
      </section>
      <p className="disclaimer">Simulator thresholds are not vehicle safety limits. Installed alert limits require sensor calibration and comparison to trusted references.</p>
    </main>
  );
}

function beep(contextRef: React.MutableRefObject<AudioContext | null>) {
  const context = contextRef.current;
  if (!context) return;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.frequency.value = 880;
  gain.gain.setValueAtTime(0.06, context.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start(); oscillator.stop(context.currentTime + 0.18);
}
