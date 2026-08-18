import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const directories: string[] = [];
afterEach(() => directories.splice(0).forEach((directory) => fs.rmSync(directory, { recursive: true, force: true })));

describe('telemetry hub', () => {
  it('persists simulated telemetry and exports it as CSV', async () => {
    const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-hub-'));
    directories.push(dataDirectory);
    const { app } = await buildApp(loadConfig({ dataDirectory, databasePath: path.join(dataDirectory, 'test.sqlite'), simulatorEnabled: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));

    const latest = await app.inject({ method: 'GET', url: '/api/telemetry/latest' });
    expect(latest.statusCode).toBe(200);
    expect(latest.json().readings).toHaveLength(7);

    const csv = await app.inject({ method: 'GET', url: `/api/export.csv?from=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}&to=${encodeURIComponent(new Date().toISOString())}` });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('oil_pressure');
    await app.close();
  });

  it('accepts a restarted simulator and applies a scenario immediately', async () => {
    const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-hub-restart-'));
    directories.push(dataDirectory);
    const config = loadConfig({ dataDirectory, databasePath: path.join(dataDirectory, 'test.sqlite'), simulatorEnabled: true });

    const first = await buildApp(config);
    await first.app.inject({ method: 'POST', url: '/api/simulator/scenario', payload: { scenario: 'climb' } });
    expect((await first.app.inject({ method: 'GET', url: '/api/telemetry/latest' })).json().readings.find((reading: { sensorId: string }) => reading.sensorId === 'oil_pressure').value).toBe(39);
    await first.app.close();

    const restarted = await buildApp(config);
    await restarted.app.inject({ method: 'POST', url: '/api/simulator/scenario', payload: { scenario: 'low-oil-pressure' } });
    expect((await restarted.app.inject({ method: 'GET', url: '/api/telemetry/latest' })).json().readings.find((reading: { sensorId: string }) => reading.sensorId === 'oil_pressure').value).toBe(32);
    await restarted.app.close();
  });

  it('keeps purchase, inventory, service use, and fuel records distinct', async () => {
    const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-records-'));
    directories.push(dataDirectory);
    const { app, database } = await buildApp(loadConfig({ dataDirectory, databasePath: path.join(dataDirectory, 'test.sqlite'), simulatorEnabled: false }));
    const purchase = await app.inject({ method: 'POST', url: '/api/purchases', payload: { assetId: 'coach', purchasedAt: '2026-06-21T12:00:00.000Z', receiptTotal: 80, lines: [{ itemName: '10W-30 oil', quantity: 10, unit: 'qt', unitCost: 8, disposition: 'inventory' }] } });
    expect(purchase.statusCode).toBe(200);
    const inventory = (await app.inject({ method: 'GET', url: '/api/inventory' })).json().items;
    expect(inventory[0].quantity).toBe(10);
    const service = await app.inject({ method: 'POST', url: '/api/services', payload: { assetId: 'coach', serviceType: 'Oil change', occurredAt: '2026-06-21T13:00:00.000Z', odometer: 81650, workPerformed: 'Changed oil', parts: [{ inventoryItemId: inventory[0].id, quantity: 6 }] } });
    expect(service.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/inventory' })).json().items[0].quantity).toBe(4);
    await app.inject({ method: 'POST', url: '/api/fuel-fills', payload: { filledAt: '2026-06-21T12:00:00.000Z', odometer: 81650, gallons: 20, total: 70 } });
    const fill = await app.inject({ method: 'POST', url: '/api/fuel-fills', payload: { filledAt: '2026-06-22T12:00:00.000Z', odometer: 81850, gallons: 20, total: 70 } });
    expect(fill.json().mpg).toBe(10);
    await app.inject({ method: 'POST', url: '/api/maintenance-intervals', payload: { assetId: 'coach', title: 'Transmission service', component: 'transmission' } });
    expect((await app.inject({ method: 'GET', url: '/api/maintenance-plan' })).json().intervals[0].title).toBe('Transmission service');
    const receipt = database.sqlite.prepare(`INSERT INTO receipts (stored_name,original_name,review_status,created_at) VALUES (?,?,?,?)`).run('test-receipt.pdf', 'test-receipt.pdf', 'needs_review', new Date().toISOString());
    const review = await app.inject({ method: 'POST', url: `/api/receipts/${receipt.lastInsertRowid}/review`, payload: { vendor: 'Test vendor', occurredAt: '2026-06-22T12:00:00.000Z', total: 80, allocations: [{ recordType: 'purchase', recordId: purchase.json().id, amount: 80 }] } });
    expect(review.json()).toMatchObject({ reviewStatus: 'reviewed', allocated: 80, discrepancy: 0 });
    expect((await app.inject({ method: 'GET', url: '/api/receipts' })).json().receipts[0]).toMatchObject({ review_status: 'reviewed', allocated: 80 });
    await app.close();
  });
});
