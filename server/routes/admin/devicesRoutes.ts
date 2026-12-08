import { Router } from 'express';
import { z } from 'zod';
import { getDb, withImmediateTransaction } from '../../db/database.js';
import { enforceBusinessAccess, requirePermission } from '../../middleware/auth.js';
import { writeAuditLog } from '../../services/auditService.js';
import { computeDeviceHealth, evaluateOfflineDevices } from '../../services/deviceReliabilityService.js';
import { generateId, generateRandomToken, sha256Hex } from '../../utils/crypto.js';
import { getTenantWhereClause } from './adminShared.js';

export const devicesRoutes = Router();

devicesRoutes.get('/devices', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'd.business_id');
  if (!scope.ok) return;

  const devices = db
    .prepare(
      `SELECT d.id, d.business_id, b.name as business_name, d.device_uid, d.device_name,
              d.status, d.app_version, d.sim_info_json, d.health_json,
              d.last_heartbeat_at, d.last_sync_at, d.last_successful_sync_at,
              d.pending_event_count, d.offline_threshold_sec, d.last_reboot_at, d.last_sync_error,
              d.approved_at, d.revoked_at, d.created_at,
              (SELECT COUNT(*) FROM sms_events se WHERE se.device_id = d.id) as synced_sms_count
       FROM android_devices d
       JOIN businesses b ON b.id = d.business_id
       WHERE ${scope.sql}
       ORDER BY d.created_at DESC, d.rowid DESC`
    )
    .all(...scope.params) as Array<
    Parameters<typeof computeDeviceHealth>[0] & Record<string, unknown>
  >;

  const enriched = devices.map((d) => ({
    ...d,
    reliability: computeDeviceHealth(d),
  }));
  res.json({ devices: enriched });
});

devicesRoutes.patch('/devices/:id', requirePermission('device:manage'), (req, res) => {
  const schema = z.object({
    deviceName: z.string().min(2).max(120).optional(),
    offlineThresholdSec: z.number().int().min(30).max(86400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const device = db.prepare('SELECT id, business_id FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  db.prepare(
    `UPDATE android_devices
     SET device_name = COALESCE(?, device_name),
         offline_threshold_sec = COALESCE(?, offline_threshold_sec),
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(parsed.data.deviceName ?? null, parsed.data.offlineThresholdSec ?? null, device.id);

  res.json({ device: db.prepare('SELECT * FROM android_devices WHERE id = ?').get(device.id) });
});

devicesRoutes.post('/devices/check-offline', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const allowedBusinesses = req.authUser!.isSuperAdmin ? undefined : req.authUser!.businessIds;
  const triggered = evaluateOfflineDevices(db, Date.now(), allowedBusinesses);
  res.json({ evaluatedAt: new Date().toISOString(), offlineAlertsTriggered: triggered });
});

devicesRoutes.get('/devices/pairing-tokens', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 't.business_id');
  if (!scope.ok) return;

  const pairingTokens = db
    .prepare(
      `SELECT t.id, t.business_id, b.name as business_name, t.label,
              t.created_at, t.used_at, t.used_by_device_id, d.device_name as used_by_device_name
       FROM device_pairing_tokens t
       JOIN businesses b ON b.id = t.business_id
       LEFT JOIN android_devices d ON d.id = t.used_by_device_id
       WHERE ${scope.sql}
       ORDER BY t.created_at DESC, t.rowid DESC`
    )
    .all(...scope.params);

  res.json({ pairingTokens });
});

devicesRoutes.post('/devices/pairing-token', requirePermission('device:manage'), (req, res) => {
  const schema = z.object({
    businessId: z.string().min(2),
    label: z.string().min(2).max(80),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const access = enforceBusinessAccess(req, res, parsed.data.businessId);
  if (!access.allowed) return;

  const db = getDb();
  const rawToken = `plpair_${generateRandomToken(16)}`;
  const id = generateId('ptok');
  const expiresAt = '9999-12-31T23:59:59.000Z';

  db.prepare(
    `INSERT INTO device_pairing_tokens (id, business_id, token_hash, label, created_by, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, parsed.data.businessId, sha256Hex(rawToken), parsed.data.label.trim(), req.authUser!.id, expiresAt);

  writeAuditLog(db, {
    businessId: parsed.data.businessId,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'DEVICE_PAIRING_TOKEN_ISSUED',
    resourceType: 'PAIRING_TOKEN',
    resourceId: id,
    newState: { label: parsed.data.label, neverExpires: true },
  });

  res.status(201).json({
    pairingTokenId: id,
    pairingToken: rawToken,
    expiresAt: null,
    neverExpires: true,
    businessId: parsed.data.businessId,
  });
});

devicesRoutes.delete('/devices/pairing-tokens/:id', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const tokenRow = db
    .prepare('SELECT id, business_id, label FROM device_pairing_tokens WHERE id = ?')
    .get(req.params.id) as { id: string; business_id: string; label: string } | undefined;

  if (!tokenRow) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Pairing code not found' });
    return;
  }

  const access = enforceBusinessAccess(req, res, tokenRow.business_id);
  if (!access.allowed) return;

  db.prepare('DELETE FROM device_pairing_tokens WHERE id = ?').run(tokenRow.id);

  writeAuditLog(db, {
    businessId: tokenRow.business_id,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'DEVICE_PAIRING_TOKEN_DELETED',
    resourceType: 'PAIRING_TOKEN',
    resourceId: tokenRow.id,
    previousState: { label: tokenRow.label },
  });

  res.json({ ok: true, deletedId: tokenRow.id });
});

devicesRoutes.post('/devices/:id/approve', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const device = db.prepare('SELECT * FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; status: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  if (device.status === 'REVOKED') {
    res.status(400).json({ error: 'DEVICE_REVOKED', message: 'Revoked device cannot be re-approved; re-enroll required' });
    return;
  }

  db.prepare(
    `UPDATE android_devices
     SET status = 'ACTIVE', approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`
  ).run(req.authUser!.id, device.id);

  writeAuditLog(db, {
    businessId: device.business_id,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'DEVICE_APPROVED',
    resourceType: 'ANDROID_DEVICE',
    resourceId: device.id,
    previousState: { status: device.status },
    newState: { status: 'ACTIVE' },
  });

  res.json({ ok: true, status: 'ACTIVE' });
});

devicesRoutes.post('/devices/:id/revoke', requirePermission('device:manage'), (req, res) => {
  const schema = z.object({ reason: z.string().min(3).max(240).default('Revoked by administrator') });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const device = db.prepare('SELECT * FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; status: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  db.prepare(
    `UPDATE android_devices
     SET status = 'REVOKED', revoked_by = ?, revoked_at = datetime('now'),
         revocation_reason = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(req.authUser!.id, parsed.data.reason, device.id);

  writeAuditLog(db, {
    businessId: device.business_id,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'DEVICE_REVOKED',
    resourceType: 'ANDROID_DEVICE',
    resourceId: device.id,
    previousState: { status: device.status },
    newState: { status: 'REVOKED', reason: parsed.data.reason },
  });

  res.json({ ok: true, status: 'REVOKED' });
});

devicesRoutes.delete('/devices/:id', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const device = db.prepare('SELECT * FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; device_uid: string; device_name: string; status: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  withImmediateTransaction(db, () => {
    db.prepare('UPDATE device_pairing_tokens SET used_by_device_id = NULL WHERE used_by_device_id = ?').run(
      device.id
    );
    db.prepare('DELETE FROM sms_events WHERE device_id = ?').run(device.id);
    db.prepare('DELETE FROM android_devices WHERE id = ?').run(device.id);

    writeAuditLog(db, {
      businessId: device.business_id,
      actorType: 'USER',
      actorId: req.authUser!.id,
      action: 'DEVICE_DELETED',
      resourceType: 'ANDROID_DEVICE',
      resourceId: device.id,
      previousState: {
        deviceUid: device.device_uid,
        deviceName: device.device_name,
        status: device.status,
      },
    });
  });

  res.json({ ok: true, deletedId: device.id });
});

devicesRoutes.get('/devices/:id/events', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const device = db.prepare('SELECT id, business_id FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  const events = db
    .prepare(
      `SELECT id, provider_id, receiving_account_id, sender_address, parsed_json,
              received_at, ingested_at, status
       FROM sms_events WHERE device_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50`
    )
    .all(device.id);
  res.json({ events });
});
