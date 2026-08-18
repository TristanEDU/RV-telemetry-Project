import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { decodeFrame, type TelemetrySample } from '@rv/contracts';
import { EngineSimulator, simulatorScenarios, type SimulatorScenario } from '@rv/simulator';
import { z } from 'zod';
import type { HubConfig } from './config.js';
import { TelemetryDatabase } from './database.js';
import { processRpm } from './runtime.js';
import { registerRecordsRoutes } from './records.js';
import { sensorDefinitionById, sensorDefinitions, severityFor, type AlertSeverity } from './sensors.js';

interface BroadcastEvent {
  type: 'telemetry' | 'alert' | 'simulator';
  payload: unknown;
}

export async function buildApp(config: HubConfig) {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });
  const database = new TelemetryDatabase(config.databasePath);
  database.seedSensorDefinitions(sensorDefinitions);
  const simulator = new EngineSimulator();
  const sockets = new Set<{ send: (message: string) => void; readyState: number }>();

  const broadcast = (event: BroadcastEvent) => {
    const message = JSON.stringify(event);
    for (const socket of sockets) {
      if (socket.readyState === 1) socket.send(message);
    }
  };

  const ingestLine = (line: string) => {
    const frame = decodeFrame(line);
    const sample: TelemetrySample = { ...frame, observedAt: new Date().toISOString() };
    if (!database.insertSample(sample)) return;
    const definition = sensorDefinitionById.get(sample.sensorId);
    if (!definition) return;
    const severity = severityFor(definition, sample.value, sample.quality);
    const previous = database.currentAlert(sample.sensorId);
    if (previous?.severity !== severity) {
      const message = alertMessage(definition.label, severity, sample.value, sample.unit);
      const alert = { sensorId: sample.sensorId, severity, value: sample.value, unit: sample.unit, observedAt: sample.observedAt, message };
      database.setAlert(alert);
      broadcast({ type: 'alert', payload: alert });
    }
    if (sample.sensorId === 'engine_rpm') processRpm(database, sample.value, sample.observedAt);
    const latestReading = database.latestReadings().find((reading) => reading.sensorId === sample.sensorId);
    broadcast({ type: 'telemetry', payload: latestReading ?? sample });
  };

  await app.register(cors, { origin: true });
  await app.register(websocket);
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 5 } });
  registerRecordsRoutes(app, database, config.dataDirectory);

  app.get('/api/health', async () => ({
    status: 'ok',
    simulator: simulator.state(),
    storage: { journalMode: 'WAL', databasePath: config.databasePath }
  }));

  app.get('/api/telemetry/latest', async () => ({ readings: database.latestReadings() }));

  app.get('/api/telemetry', async (request) => {
    const query = z.object({
      sensorId: z.string(),
      from: z.string().datetime().default(new Date(Date.now() - 30 * 60_000).toISOString()),
      to: z.string().datetime().default(new Date().toISOString()),
      interval: z.enum(['raw', 'minute', 'hour']).default('raw')
    }).parse(request.query);
    return { sensorId: query.sensorId, interval: query.interval, samples: database.history(query.sensorId, query.from, query.to, query.interval) };
  });

  app.get('/api/alerts', async () => ({ alerts: database.alerts() }));
  app.get('/api/runtime', async () => ({ state: database.runtimeState(), sessions: database.runtimeSessions() }));

  app.get('/api/export.csv', async (request, reply) => {
    const query = z.object({
      from: z.string().datetime().default(new Date(Date.now() - 30 * 60_000).toISOString()),
      to: z.string().datetime().default(new Date().toISOString())
    }).parse(request.query);
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="rv-telemetry.csv"');
    return database.exportCsv(query.from, query.to);
  });

  app.get('/api/simulator', async () => simulator.state());
  app.post('/api/simulator/scenario', async (request, reply) => {
    if (!config.simulatorEnabled) return reply.code(403).send({ error: 'Simulator is disabled.' });
    const body = z.object({ scenario: z.enum(simulatorScenarios) }).parse(request.body);
    const state = simulator.setScenario(body.scenario as SimulatorScenario);
    broadcast({ type: 'simulator', payload: state });
    return state;
  });

  app.get('/ws', { websocket: true }, (socket) => {
    const socketLike = socket as unknown as { send: (message: string) => void; readyState: number; on: (event: string, listener: () => void) => void };
    sockets.add(socketLike);
    socketLike.send(JSON.stringify({ type: 'snapshot', payload: { readings: database.latestReadings(), alerts: database.alerts(), simulator: simulator.state() } }));
    socketLike.on('close', () => sockets.delete(socketLike));
  });

  if (fs.existsSync(config.dashboardDirectory)) {
    await app.register(fastifyStatic, { root: config.dashboardDirectory, prefix: '/assets/' });
    app.get('/', async (_request, reply) => reply.sendFile('index.html'));
    app.setNotFoundHandler(async (request, reply) => {
      if (!request.url.startsWith('/api/') && !request.url.startsWith('/ws')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  simulator.on('frame', ingestLine);
  simulator.on('state', (state) => broadcast({ type: 'simulator', payload: state }));
  if (config.simulatorEnabled) simulator.start();

  app.addHook('onClose', async () => {
    simulator.stop();
    database.close();
  });

  return { app, database, simulator, ingestLine };
}

function alertMessage(label: string, severity: AlertSeverity, value: number, unit: string): string {
  if (severity === 'normal') return `${label} returned to normal.`;
  if (severity === 'fault') return `${label} sensor data is unavailable or invalid.`;
  return `${label} is ${severity}: ${value.toFixed(1)} ${unit}.`;
}
