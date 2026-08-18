import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TelemetryDatabase } from './database.js';

const asset = z.enum(['coach', 'generator']);
const parts = z.array(z.object({ inventoryItemId: z.number().int(), quantity: z.number().positive() })).default([]);
const allocationType = z.enum(['service', 'repair', 'purchase', 'fuel']);
const now = () => new Date().toISOString();

export function registerRecordsRoutes(app: FastifyInstance, database: TelemetryDatabase, dataDirectory: string): void {
  const db = database.sqlite;
  const attachmentDirectory = path.join(dataDirectory, 'attachments');
  fs.mkdirSync(attachmentDirectory, { recursive: true });

  app.get('/api/assets', async () => ({ assets: db.prepare('SELECT id, name, kind FROM assets').all() }));
  app.get('/api/garage/overview', async () => ({
    assets: db.prepare('SELECT id, name, kind FROM assets').all(),
    due: db.prepare("SELECT * FROM maintenance_intervals WHERE status='open' ORDER BY due_date LIMIT 8").all(),
    repairs: db.prepare("SELECT * FROM repair_records WHERE status != 'complete' ORDER BY occurred_at DESC LIMIT 8").all(),
    receipts: db.prepare("SELECT * FROM receipts WHERE review_status='needs_review' ORDER BY created_at DESC").all(),
    inventory: db.prepare('SELECT * FROM inventory_items WHERE quantity > 0 ORDER BY quantity ASC, name LIMIT 12').all()
  }));
  app.get('/api/inventory', async () => ({ items: db.prepare('SELECT * FROM inventory_items ORDER BY asset_id, name').all() }));
  app.get('/api/maintenance-plan', async () => ({ intervals: db.prepare('SELECT * FROM maintenance_intervals ORDER BY status, due_date').all() }));
  app.post('/api/maintenance-intervals', async (request) => {
    const body = z.object({ assetId: asset, title: z.string().min(1), component: z.string().optional(), dueDate: z.string().optional(), dueOdometer: z.number().optional(), dueEngineHours: z.number().optional(), dueGeneratorHours: z.number().optional(), notes: z.string().optional() }).parse(request.body);
    const result = db.prepare(`INSERT INTO maintenance_intervals (asset_id,title,component,due_date,due_odometer,due_engine_hours,due_generator_hours,notes)
      VALUES (@assetId,@title,@component,@dueDate,@dueOdometer,@dueEngineHours,@dueGeneratorHours,@notes)`).run({
      ...body,
      component: body.component ?? null,
      dueDate: body.dueDate ?? null,
      dueOdometer: body.dueOdometer ?? null,
      dueEngineHours: body.dueEngineHours ?? null,
      dueGeneratorHours: body.dueGeneratorHours ?? null,
      notes: body.notes ?? null
    });
    return { id: Number(result.lastInsertRowid) };
  });
  app.get('/api/receipts', async () => ({ receipts: receiptRows(db), records: historyRows(db) }));
  app.get('/api/attachments/:storedName', async (request, reply) => {
    const { storedName } = z.object({ storedName: z.string().min(1).max(255) }).parse(request.params);
    if (path.basename(storedName) !== storedName) return reply.code(404).send({ error: 'Attachment not found.' });
    const attachment = db.prepare(`SELECT stored_name AS storedName, mime_type AS mimeType FROM receipts WHERE stored_name=?
      UNION ALL SELECT stored_name AS storedName, mime_type AS mimeType FROM attachments WHERE stored_name=? LIMIT 1`).get(storedName, storedName) as { storedName: string; mimeType: string | null } | undefined;
    if (!attachment) return reply.code(404).send({ error: 'Attachment not found.' });
    return reply.type(attachment.mimeType ?? 'application/octet-stream').send(fs.createReadStream(path.join(attachmentDirectory, attachment.storedName)));
  });
  app.post('/api/receipts/:id/review', async (request) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({
      vendor: z.string().trim().min(1).optional(),
      occurredAt: z.string().datetime().optional(),
      total: z.number().nonnegative().optional(),
      allocations: z.array(z.object({ recordType: allocationType, recordId: z.number().int().positive(), amount: z.number().nonnegative() })).default([])
    }).parse(request.body);
    const receipt = db.prepare('SELECT vendor, occurred_at AS occurredAt, total FROM receipts WHERE id=?').get(id) as { vendor: string | null; occurredAt: string | null; total: number | null } | undefined;
    if (!receipt) throw new Error('Receipt not found.');
    const tables: Record<z.infer<typeof allocationType>, string> = { service: 'service_records', repair: 'repair_records', purchase: 'purchase_records', fuel: 'fuel_fills' };
    const save = db.transaction(() => {
      for (const allocation of body.allocations) {
        const exists = db.prepare(`SELECT 1 FROM ${tables[allocation.recordType]} WHERE id=?`).get(allocation.recordId);
        if (!exists) throw new Error(`Related ${allocation.recordType} record was not found.`);
      }
      db.prepare('DELETE FROM receipt_allocations WHERE receipt_id=?').run(id);
      const insert = db.prepare('INSERT INTO receipt_allocations (receipt_id,record_type,record_id,amount) VALUES (?,?,?,?)');
      for (const allocation of body.allocations) insert.run(id, allocation.recordType, allocation.recordId, allocation.amount);
      const total = body.total ?? receipt.total;
      const allocated = body.allocations.reduce((sum, allocation) => sum + allocation.amount, 0);
      const reviewStatus = total !== null && total !== undefined && Math.abs(total - allocated) < 0.01 ? 'reviewed' : 'needs_review';
      db.prepare(`UPDATE receipts SET vendor=?, occurred_at=?, total=?, review_status=? WHERE id=?`).run(
        body.vendor ?? receipt.vendor,
        body.occurredAt ?? receipt.occurredAt,
        total ?? null,
        reviewStatus,
        id
      );
      return { reviewStatus, allocated, discrepancy: total === null || total === undefined ? null : Math.round((total - allocated) * 100) / 100 };
    });
    return save();
  });
  app.get('/api/history', async () => ({ records: db.prepare(`
    SELECT 'service' AS type,id,asset_id AS assetId,service_type AS title,occurred_at AS occurredAt,status,component FROM service_records
    UNION ALL SELECT 'repair',id,asset_id,title,occurred_at,status,component FROM repair_records
    UNION ALL SELECT 'purchase',id,asset_id,COALESCE(vendor,'Purchase'),purchased_at,review_status,NULL FROM purchase_records
    UNION ALL SELECT 'fuel',id,'coach','Fuel fill',filled_at,'complete',NULL FROM fuel_fills
    ORDER BY occurredAt DESC LIMIT 100`).all() }));

  app.post('/api/services', async (request) => {
    const body = z.object({ assetId: asset, component: z.string().optional(), serviceType: z.string().min(1), occurredAt: z.string(), odometer: z.number().optional(), generatorHours: z.number().optional(), engineHours: z.number().optional(), workPerformed: z.string().min(1), outcome: z.string().optional(), followUp: z.string().optional(), parts }).parse(request.body);
    if ((body.assetId === 'coach' && body.odometer === undefined) || (body.assetId === 'generator' && body.generatorHours === undefined)) throw new Error('Coach services require odometer; generator services require generator hours.');
    const create = db.transaction(() => {
      const result = db.prepare(`INSERT INTO service_records (asset_id,component,service_type,occurred_at,odometer,generator_hours,engine_hours,work_performed,outcome,follow_up,created_at) VALUES (@assetId,@component,@serviceType,@occurredAt,@odometer,@generatorHours,@engineHours,@workPerformed,@outcome,@followUp,@createdAt)`).run({ ...body, component:body.component??null, odometer:body.odometer??null, generatorHours:body.generatorHours??null, engineHours:body.engineHours??null, outcome:body.outcome??null, followUp:body.followUp??null, createdAt: now() });
      for (const part of body.parts) consumePart(db, part.inventoryItemId, part.quantity, 'service', Number(result.lastInsertRowid), body.occurredAt);
      return Number(result.lastInsertRowid);
    });
    return { id: create() };
  });

  app.post('/api/repairs', async (request) => {
    const body = z.object({ assetId: asset, component: z.string().optional(), title: z.string().min(1), symptom: z.string().min(1), diagnosis: z.string().optional(), workPerformed: z.string().optional(), outcome: z.string().optional(), status: z.enum(['open', 'in_progress', 'complete']).default('open'), occurredAt: z.string(), odometer: z.number().optional(), generatorHours: z.number().optional(), followUp: z.string().optional(), parts }).parse(request.body);
    const create = db.transaction(() => {
      const result = db.prepare(`INSERT INTO repair_records (asset_id,component,title,symptom,diagnosis,work_performed,outcome,status,occurred_at,odometer,generator_hours,follow_up,created_at) VALUES (@assetId,@component,@title,@symptom,@diagnosis,@workPerformed,@outcome,@status,@occurredAt,@odometer,@generatorHours,@followUp,@createdAt)`).run({ ...body, component:body.component??null, diagnosis:body.diagnosis??null, workPerformed:body.workPerformed??null, outcome:body.outcome??null, odometer:body.odometer??null, generatorHours:body.generatorHours??null, followUp:body.followUp??null, createdAt: now() });
      for (const part of body.parts) consumePart(db, part.inventoryItemId, part.quantity, 'repair', Number(result.lastInsertRowid), body.occurredAt);
      return Number(result.lastInsertRowid);
    });
    return { id: create() };
  });

  app.post('/api/purchases', async (request) => {
    const body = z.object({ assetId: asset, vendor: z.string().optional(), purchasedAt: z.string(), receiptTotal: z.number().optional(), reportedTotal: z.number().optional(), notes: z.string().optional(), lines: z.array(z.object({ itemName: z.string().min(1), partNumber: z.string().optional(), quantity: z.number().positive(), unit: z.string().min(1), unitCost: z.number().optional(), disposition: z.enum(['inventory', 'consumed', 'expense']), storageLocation: z.string().optional() })).min(1) }).parse(request.body);
    const create = db.transaction(() => {
      const lineTotal = body.lines.reduce((sum, line) => sum + (line.unitCost ?? 0) * line.quantity, 0);
      const reviewStatus = body.receiptTotal !== undefined && Math.abs(body.receiptTotal - lineTotal) < 0.01 ? 'reviewed' : 'needs_review';
      const result = db.prepare(`INSERT INTO purchase_records (asset_id,vendor,purchased_at,receipt_total,reported_total,notes,review_status,created_at) VALUES (@assetId,@vendor,@purchasedAt,@receiptTotal,@reportedTotal,@notes,@reviewStatus,@createdAt)`).run({ ...body, vendor:body.vendor??null, receiptTotal:body.receiptTotal??null, reportedTotal:body.reportedTotal??null, notes:body.notes??null, reviewStatus, createdAt: now() });
      const purchaseId = Number(result.lastInsertRowid);
      for (const line of body.lines) {
        db.prepare(`INSERT INTO purchase_line_items (purchase_id,item_name,part_number,quantity,unit,unit_cost,disposition,storage_location) VALUES (?,?,?,?,?,?,?,?)`).run(purchaseId, line.itemName, line.partNumber ?? null, line.quantity, line.unit, line.unitCost ?? null, line.disposition, line.storageLocation ?? null);
        if (line.disposition !== 'expense') addInventory(db, body.assetId, line, purchaseId, body.purchasedAt);
      }
      return purchaseId;
    });
    return { id: create() };
  });

  app.post('/api/fuel-fills', async (request) => {
    const body = z.object({ filledAt: z.string(), odometer: z.number().positive(), gallons: z.number().positive(), total: z.number().nonnegative(), vendor: z.string().optional(), grade: z.string().optional(), notes: z.string().optional(), receiptId: z.number().int().optional() }).parse(request.body);
    const result = db.prepare(`INSERT INTO fuel_fills (filled_at,odometer,gallons,total,vendor,grade,notes,receipt_id,created_at) VALUES (@filledAt,@odometer,@gallons,@total,@vendor,@grade,@notes,@receiptId,@createdAt)`).run({ ...body, vendor:body.vendor??null, grade:body.grade??null, notes:body.notes??null, receiptId:body.receiptId??null, createdAt: now() });
    const fills = db.prepare('SELECT * FROM fuel_fills ORDER BY odometer DESC LIMIT 2').all() as Array<{ odometer: number; gallons: number }>;
    const mpg = fills.length === 2 && fills[1].gallons > 0 ? (fills[0].odometer - fills[1].odometer) / fills[0].gallons : null;
    return { id: Number(result.lastInsertRowid), mpg };
  });

  app.post('/api/attachments', async (request) => {
    const file = await request.file();
    if (!file) throw new Error('A file is required.');
    const fields = file.fields as Record<string, { value?: unknown }>;
    const recordType = String(fields.recordType?.value ?? 'receipt');
    const recordId = Number(fields.recordId?.value ?? 0);
    const buffer = await file.toBuffer();
    const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
    const storedName = `${Date.now()}-${checksum.slice(0, 12)}-${file.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    fs.writeFileSync(path.join(attachmentDirectory, storedName), buffer, { mode: 0o600 });
    if (recordType === 'receipt') {
      const result = db.prepare(`INSERT INTO receipts (stored_name,original_name,mime_type,checksum,created_at) VALUES (?,?,?,?,?)`).run(storedName, file.filename, file.mimetype, checksum, now());
      return { id: Number(result.lastInsertRowid), storedName, reviewStatus: 'needs_review' };
    }
    const result = db.prepare(`INSERT INTO attachments (record_type,record_id,stored_name,original_name,mime_type,checksum,created_at) VALUES (?,?,?,?,?,?,?)`).run(recordType, recordId, storedName, file.filename, file.mimetype, checksum, now());
    return { id: Number(result.lastInsertRowid), storedName };
  });
}

function historyRows(db: any) {
  return db.prepare(`
    SELECT 'service' AS type,id,asset_id AS assetId,service_type AS title,occurred_at AS occurredAt,status,component FROM service_records
    UNION ALL SELECT 'repair',id,asset_id,title,occurred_at,status,component FROM repair_records
    UNION ALL SELECT 'purchase',id,asset_id,COALESCE(vendor,'Purchase'),purchased_at,review_status,NULL FROM purchase_records
    UNION ALL SELECT 'fuel',id,'coach','Fuel fill',filled_at,'complete',NULL FROM fuel_fills
    ORDER BY occurredAt DESC LIMIT 100`).all();
}

function receiptRows(db: any) {
  const receipts = db.prepare(`SELECT r.*, COALESCE(SUM(a.amount), 0) AS allocated FROM receipts r
    LEFT JOIN receipt_allocations a ON a.receipt_id=r.id GROUP BY r.id ORDER BY r.created_at DESC`).all() as Array<Record<string, unknown> & { id: number }>;
  const allocations = db.prepare(`SELECT receipt_id AS receiptId, record_type AS recordType, record_id AS recordId, amount
    FROM receipt_allocations ORDER BY id`).all() as Array<{ receiptId: number; recordType: string; recordId: number; amount: number }>;
  return receipts.map((receipt) => ({ ...receipt, allocations: allocations.filter((allocation) => allocation.receiptId === receipt.id) }));
}

function addInventory(db: any, assetId: string, line: any, purchaseId: number, occurredAt: string) {
  let item = db.prepare('SELECT id FROM inventory_items WHERE asset_id=? AND name=? AND part_number IS ?').get(assetId, line.itemName, line.partNumber ?? null) as { id: number } | undefined;
  if (!item) { const result = db.prepare('INSERT INTO inventory_items (asset_id,name,part_number,unit,quantity,storage_location) VALUES (?,?,?,?,0,?)').run(assetId, line.itemName, line.partNumber ?? null, line.unit, line.storageLocation ?? null); item = { id: Number(result.lastInsertRowid) }; }
  db.prepare('UPDATE inventory_items SET quantity=quantity+? WHERE id=?').run(line.quantity, item.id);
  db.prepare('INSERT INTO inventory_movements (inventory_item_id,quantity_delta,reason,related_type,related_id,occurred_at) VALUES (?,?,?,?,?,?)').run(item.id, line.quantity, 'purchase', 'purchase', purchaseId, occurredAt);
}
function consumePart(db: any, itemId: number, quantity: number, relatedType: string, relatedId: number, occurredAt: string) {
  db.prepare('UPDATE inventory_items SET quantity=quantity-? WHERE id=?').run(quantity, itemId);
  db.prepare('INSERT INTO inventory_movements (inventory_item_id,quantity_delta,reason,related_type,related_id,occurred_at) VALUES (?,?,?,?,?,?)').run(itemId, -quantity, 'consumed', relatedType, relatedId, occurredAt);
}
