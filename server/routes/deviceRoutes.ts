import { Router } from 'express';
import { z } from 'zod';
import { getDb, withImmediateTransaction } from '../db/database.js';
import { requireDeviceHmac } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { writeAuditLog } from '../services/auditService.js';
import { computeDeviceHealth, markDeviceSynced } from '../services/deviceReliabilityService.js';
import { ingestSmsAndEvaluate } from '../services/verificationEngine.js';
import { encryptSecret, generateId, generateRandomToken, sha256Hex } from '../utils/crypto.js';

export const deviceRoutes = Router();
export const smsRoutes = Router();

const deviceLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  keyPrefix: 'device',
});

const enrollSchema = z.object({
  pairingToken: z.string().min(12).max(128),
  deviceUid: z.string().min(4).max(120),
  deviceName: z.string().min(2).max(120),
  appVersion: z.string().max(40).optional(),
  simInfo: z
    .array(
      z.object({
        slot: z.number().int().min(0).max(4),
        carrier: z.string().max(80).optional(),
        number: z.string().max(30).optional(),
        iccidHash: z.string().max(128).optional(),
      })
    )
    .optional(),
});

// POST /api/v1/devices/enroll (Pairing token exchange -> returns HMAC secret ONCE)
deviceRoutes.post('/enroll', deviceLimiter, (req, res) => {
  const parsed = enrollSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const tokenHash = sha256Hex(parsed.data.pairingToken.trim());

  try {
    const result = withImmediateTransaction(db, () => {
      const pairing = db
        .prepare('SELECT * FROM device_pairing_tokens WHERE token_hash = ?')
        .get(tokenHash) as
        | {
            id: string;
            business_id: string;
            expires_at: string;
            used_at: string | null;
          }
        | undefined;

      if (!pairing) {
        throw new Error('INVALID_PAIRING_TOKEN');
      }
      if (pairing.used_at) {
        throw new Error('PAIRING_TOKEN_USED');
      }
      if (new Date(pairing.expires_at).getTime() <= Date.now()) {
        throw new Error('PAIRING_TOKEN_EXPIRED');
      }

      const existingDevice = db
        .prepare('SELECT id FROM android_devices WHERE device_uid = ?')
        .get(parsed.data.deviceUid.trim()) as { id: string } | undefined;
      if (existingDevice) {
        throw new Error('DEVICE_UID_ALREADY_ENROLLED');
      }

      const deviceId = generateId('dev');
      const hmacSecret = generateRandomToken(32);
      const encryptedSecret = encryptSecret(hmacSecret);

      db.prepare(
        `INSERT INTO android_devices (
          id, business_id, device_uid, device_name, status, pairing_token_hash,
          device_secret_enc, sim_info_json, app_version
        ) VALUES (?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?)`
      ).run(
        deviceId,
        pairing.business_id,
        parsed.data.deviceUid.trim(),
        parsed.data.deviceName.trim(),
        tokenHash,
        encryptedSecret,
        JSON.stringify(parsed.data.simInfo || []),
        parsed.data.appVersion || null
      );

      db.prepare(
        `UPDATE device_pairing_tokens
         SET used_at = datetime('now'), used_by_device_id = ?
         WHERE id = ?`
      ).run(deviceId, pairing.id);

      writeAuditLog(db, {
        businessId: pairing.business_id,
        actorType: 'DEVICE',
        actorId: deviceId,
        action: 'DEVICE_ENROLLED',
        resourceType: 'ANDROID_DEVICE',
        resourceId: deviceId,
        newState: { deviceUid: parsed.data.deviceUid, status: 'PENDING_APPROVAL' },
        ipAddress: req.ip,
      });

      return {
        deviceId,
        businessId: pairing.business_id,
        deviceUid: parsed.data.deviceUid.trim(),
        status: 'PENDING_APPROVAL',
        hmacSecret,
        hmacAlgorithm: 'HMAC-SHA256',
      };
    });

    res.status(201).json(result);
  } catch (err) {
    const code = err instanceof Error ? err.message : 'ENROLLMENT_FAILED';
    const status = code === 'DEVICE_UID_ALREADY_ENROLLED' ? 409 : 400;
    res.status(status).json({ error: code, message: code });
  }
});

// GET /api/v1/devices/status
deviceRoutes.get('/status', deviceLimiter, requireDeviceHmac, (req, res) => {
  const db = getDb();
  const device = db
    .prepare(
      `SELECT id, business_id, device_uid, device_name, status, approved_at, revoked_at, last_heartbeat_at
       FROM android_devices WHERE id = ?`
    )
    .get(req.authDevice!.id);
  res.json({ device });
});

// POST /api/v1/devices/heartbeat
deviceRoutes.post('/heartbeat', deviceLimiter, requireDeviceHmac, (req, res) => {
  const schema = z.object({
    appVersion: z.string().max(40).optional(),
    batteryPct: z.number().min(0).max(100).optional(),
    networkType: z.string().max(40).optional(),
    isCharging: z.boolean().optional(),
    queueDepth: z.number().int().min(0).optional(),
    pendingEventCount: z.number().int().min(0).optional(),
    lastRebootAt: z.string().max(64).optional(),
    lastSyncError: z.string().max(240).nullable().optional(),
    simInfo: z.array(z.record(z.string(), z.unknown())).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const nowIso = new Date().toISOString();
  const pendingCount = parsed.data.pendingEventCount ?? parsed.data.queueDepth ?? 0;
  const health = {
    batteryPct: parsed.data.batteryPct ?? null,
    networkType: parsed.data.networkType ?? null,
    isCharging: parsed.data.isCharging ?? null,
    queueDepth: pendingCount,
    reportedAt: nowIso,
  };

  if (parsed.data.simInfo) {
    db.prepare(
      `UPDATE android_devices
       SET last_heartbeat_at = ?, app_version = COALESCE(?, app_version),
           health_json = ?, sim_info_json = ?, pending_event_count = ?,
           last_reboot_at = COALESCE(?, last_reboot_at), last_sync_error = ?,
           offline_alert_sent_at = NULL, updated_at = ?
       WHERE id = ?`
    ).run(
      nowIso,
      parsed.data.appVersion ?? null,
      JSON.stringify(health),
      JSON.stringify(parsed.data.simInfo),
      pendingCount,
      parsed.data.lastRebootAt ?? null,
      parsed.data.lastSyncError ?? null,
      nowIso,
      req.authDevice!.id
    );
  } else {
    db.prepare(
      `UPDATE android_devices
       SET last_heartbeat_at = ?, app_version = COALESCE(?, app_version),
           health_json = ?, pending_event_count = ?,
           last_reboot_at = COALESCE(?, last_reboot_at), last_sync_error = ?,
           offline_alert_sent_at = NULL, updated_at = ?
       WHERE id = ?`
    ).run(
      nowIso,
      parsed.data.appVersion ?? null,
      JSON.stringify(health),
      pendingCount,
      parsed.data.lastRebootAt ?? null,
      parsed.data.lastSyncError ?? null,
      nowIso,
      req.authDevice!.id
    );
  }

  const row = db.prepare('SELECT * FROM android_devices WHERE id = ?').get(req.authDevice!.id) as Parameters<typeof computeDeviceHealth>[0];
  res.json({
    ok: true,
    deviceId: req.authDevice!.id,
    status: req.authDevice!.status,
    health: computeDeviceHealth(row),
    serverTime: nowIso,
  });
});

// GET /api/v1/devices/config
deviceRoutes.get('/config', deviceLimiter, requireDeviceHmac, (req, res) => {
  const db = getDb();
  const nowIso = new Date().toISOString();
  db.prepare(`UPDATE android_devices SET last_sync_at = ?, updated_at = ? WHERE id = ?`).run(
    nowIso,
    nowIso,
    req.authDevice!.id
  );

  const accounts = db
    .prepare(
      `SELECT ra.id, ra.account_number, ra.account_holder_name, ra.account_type, ra.sim_slot,
              p.code as provider_code, p.name as provider_name
       FROM receiving_accounts ra
       JOIN payment_providers p ON p.id = ra.provider_id
       WHERE ra.device_id = ? AND ra.business_id = ? AND ra.is_active = 1`
    )
    .all(req.authDevice!.id, req.authDevice!.businessId);

  const providers = db
    .prepare(
      `SELECT code, name, provider_type, sms_senders_json, txid_regex, currency
       FROM payment_providers WHERE is_active = 1`
    )
    .all() as Array<{
    code: string;
    name: string;
    provider_type: string;
    sms_senders_json: string;
    txid_regex: string;
    currency: string;
  }>;

  res.json({
    deviceId: req.authDevice!.id,
    businessId: req.authDevice!.businessId,
    syncIntervalSec: 30,
    heartbeatIntervalSec: 60,
    assignedAccounts: accounts,
    providers: providers.map((p) => ({
      code: p.code,
      name: p.name,
      providerType: p.provider_type,
      smsSenders: JSON.parse(p.sms_senders_json),
      txidRegex: p.txid_regex,
      currency: p.currency,
    })),
    serverTime: nowIso,
  });
});

const singleSmsSchema = z.object({
  senderAddress: z.string().min(1).max(64),
  body: z.string().min(5).max(2000),
  receivedAt: z.string().min(10).max(64),
  capturedAt: z.string().max(64).optional(),
  simSlot: z.number().int().min(0).max(4).nullable().optional(),
  hintedProviderCode: z.string().max(40).optional(),
  clientEventId: z.string().max(128).optional(),
  retryCount: z.number().int().min(0).max(1000).optional(),
  pendingEventCount: z.number().int().min(0).optional(),
});

// POST /api/v1/sms/events
smsRoutes.post('/events', deviceLimiter, requireDeviceHmac, (req, res) => {
  const parsed = singleSmsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  try {
    const result = ingestSmsAndEvaluate(db, {
      deviceId: req.authDevice!.id,
      businessId: req.authDevice!.businessId,
      senderAddress: parsed.data.senderAddress,
      body: parsed.data.body,
      receivedAt: parsed.data.receivedAt,
      capturedAt: parsed.data.capturedAt,
      clientEventId: parsed.data.clientEventId,
      retryCount: parsed.data.retryCount,
      simSlot: parsed.data.simSlot,
      hintedProviderCode: parsed.data.hintedProviderCode,
    });

    markDeviceSynced(db, req.authDevice!.id, parsed.data.pendingEventCount);

    res.status(result.status === 'PARSED' ? 201 : 200).json({
      acknowledged: true,
      clientEventId: parsed.data.clientEventId ?? null,
      ...result,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'SMS_INGESTION_ERROR',
      acknowledged: false,
    });
  }
});

// POST /api/v1/sms/events/batch
smsRoutes.post('/events/batch', deviceLimiter, requireDeviceHmac, (req, res) => {
  const batchSchema = z.object({
    pendingEventCount: z.number().int().min(0).optional(),
    events: z.array(singleSmsSchema).min(1).max(100),
  });
  const parsed = batchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const results = parsed.data.events.map((item) => {
    try {
      const outcome = ingestSmsAndEvaluate(db, {
        deviceId: req.authDevice!.id,
        businessId: req.authDevice!.businessId,
        senderAddress: item.senderAddress,
        body: item.body,
        receivedAt: item.receivedAt,
        capturedAt: item.capturedAt,
        clientEventId: item.clientEventId,
        retryCount: item.retryCount,
        simSlot: item.simSlot,
        hintedProviderCode: item.hintedProviderCode,
      });
      return {
        acknowledged: true,
        clientEventId: item.clientEventId ?? null,
        ...outcome,
      };
    } catch (err) {
      return {
        acknowledged: false,
        clientEventId: item.clientEventId ?? null,
        syncStatus: 'FAILED',
        paymentStatus: 'REVIEW_REQUIRED',
        error: err instanceof Error ? err.message : 'SMS_INGESTION_ERROR',
      };
    }
  });

  const remainingPending = Math.max(
    0,
    (parsed.data.pendingEventCount ?? parsed.data.events.length) -
      results.filter((r) => r.acknowledged).length
  );
  markDeviceSynced(db, req.authDevice!.id, remainingPending);

  res.status(200).json({
    processed: results.length,
    remainingPendingCount: remainingPending,
    results,
  });
});
