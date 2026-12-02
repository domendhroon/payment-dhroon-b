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

const simItemSchema = z.record(z.string(), z.unknown());

const enrollSchema = z
  .object({
    pairingToken: z.string().min(4).max(128).optional(),
    pairing_token: z.string().min(4).max(128).optional(),
    pairingCode: z.string().min(4).max(128).optional(),
    pairing_code: z.string().min(4).max(128).optional(),
    token: z.string().min(4).max(128).optional(),
    deviceUid: z.string().min(2).max(120).optional(),
    device_uid: z.string().min(2).max(120).optional(),
    deviceId: z.string().min(2).max(120).optional(),
    device_id: z.string().min(2).max(120).optional(),
    deviceName: z.string().min(1).max(120).optional(),
    device_name: z.string().min(1).max(120).optional(),
    deviceLabel: z.string().min(1).max(120).optional(),
    device_label: z.string().min(1).max(120).optional(),
    label: z.string().min(1).max(120).optional(),
    appVersion: z.string().max(40).nullish(),
    app_version: z.string().max(40).nullish(),
    version: z.string().max(40).nullish(),
    simInfo: z.array(simItemSchema).nullish(),
    sim_info: z.array(simItemSchema).nullish(),
    sims: z.array(simItemSchema).nullish(),
    simSlots: z.array(simItemSchema).nullish(),
    sim_slots: z.array(simItemSchema).nullish(),
  })
  .passthrough();

function formatZodErrorMessage(err: z.ZodError): string {
  const flat = err.flatten();
  const parts = Object.entries(flat.fieldErrors)
    .filter(([, msgs]) => Array.isArray(msgs) && msgs.length > 0)
    .map(([field, msgs]) => `${field}: ${(msgs as string[])[0]}`);
  if (parts.length > 0) return `VALIDATION_ERROR (${parts.join('; ')})`;
  if (flat.formErrors.length > 0) return `VALIDATION_ERROR (${flat.formErrors[0]})`;
  return 'VALIDATION_ERROR';
}

// POST /api/v1/devices/enroll (Pairing token exchange -> returns HMAC secret ONCE)
deviceRoutes.post('/enroll', deviceLimiter, (req, res) => {
  const parsed = enrollSchema.safeParse(req.body || {});
  if (!parsed.success) {
    const msg = formatZodErrorMessage(parsed.error);
    console.warn('[devices/enroll] 400', msg, 'keys:', Object.keys((req.body as Record<string, unknown>) || {}));
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: msg,
      details: parsed.error.flatten(),
    });
    return;
  }

  const rawPairingToken = (
    parsed.data.pairingToken ??
    parsed.data.pairing_token ??
    parsed.data.pairingCode ??
    parsed.data.pairing_code ??
    parsed.data.token ??
    ''
  ).trim();
  const rawDeviceUid = (
    parsed.data.deviceUid ??
    parsed.data.device_uid ??
    parsed.data.deviceId ??
    parsed.data.device_id ??
    ''
  ).trim();
  const rawDeviceName = (
    parsed.data.deviceName ??
    parsed.data.device_name ??
    parsed.data.deviceLabel ??
    parsed.data.device_label ??
    parsed.data.label ??
    ''
  ).trim();
  const rawAppVersion = parsed.data.appVersion ?? parsed.data.app_version ?? parsed.data.version ?? null;
  const rawSimList =
    parsed.data.simInfo ??
    parsed.data.sim_info ??
    parsed.data.sims ??
    parsed.data.simSlots ??
    parsed.data.sim_slots ??
    [];

  const missing: string[] = [];
  if (rawPairingToken.length < 12) missing.push('pairingToken (min 12 chars)');
  if (rawDeviceUid.length < 4) missing.push('deviceUid (min 4 chars)');
  if (rawDeviceName.length < 2) missing.push('deviceName (min 2 chars)');
  if (missing.length > 0) {
    const msg = `VALIDATION_ERROR (missing/invalid: ${missing.join(', ')})`;
    console.warn('[devices/enroll] 400', msg, 'keys:', Object.keys((req.body as Record<string, unknown>) || {}));
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: msg,
      receivedKeys: Object.keys((req.body as Record<string, unknown>) || {}),
    });
    return;
  }

  const normalizedSimInfo = rawSimList.map((item, idx) => {
    const rawSlot = Number(item.slot ?? item.simSlot ?? item.sim_slot ?? item.slotIndex ?? item.slot_index ?? idx);
    return {
      ...item,
      slot: Number.isFinite(rawSlot) && rawSlot >= 0 ? Math.trunc(rawSlot) : idx,
      carrier: typeof (item.carrier ?? item.carrierName) === 'string' ? String(item.carrier ?? item.carrierName) : undefined,
      number: typeof (item.number ?? item.phoneNumber) === 'string' ? String(item.number ?? item.phoneNumber) : undefined,
      iccidHash: typeof item.iccidHash === 'string' ? item.iccidHash : undefined,
    };
  });

  const db = getDb();
  const tokenHash = sha256Hex(rawPairingToken);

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
        .get(rawDeviceUid) as { id: string } | undefined;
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
        rawDeviceUid,
        rawDeviceName,
        tokenHash,
        encryptedSecret,
        JSON.stringify(normalizedSimInfo),
        rawAppVersion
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
        newState: { deviceUid: rawDeviceUid, status: 'PENDING_APPROVAL' },
        ipAddress: req.ip,
      });

      return {
        deviceId,
        businessId: pairing.business_id,
        deviceUid: rawDeviceUid,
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
  const schema = z
    .object({
      appVersion: z.string().max(40).nullish(),
      batteryPct: z.number().min(0).max(100).nullish(),
      networkType: z.string().max(40).nullish(),
      isCharging: z.boolean().nullish(),
      queueDepth: z.number().int().min(0).nullish(),
      pendingEventCount: z.number().int().min(0).nullish(),
      lastRebootAt: z.string().max(64).nullish(),
      lastSyncError: z.string().max(240).nullish(),
      simInfo: z.array(z.record(z.string(), z.unknown())).nullish(),
    })
    .passthrough();
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: formatZodErrorMessage(parsed.error),
      details: parsed.error.flatten(),
    });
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

function normalizeTimestamp(val: string | number | null | undefined): string | undefined {
  if (val === null || val === undefined) return undefined;
  if (typeof val === 'number') return new Date(val).toISOString();
  return val;
}

const singleSmsSchema = z
  .object({
    senderAddress: z.string().min(1).max(64),
    body: z.string().min(5).max(2000),
    receivedAt: z.union([z.string().min(10).max(64), z.number().int().positive()]),
    capturedAt: z.union([z.string().max(64), z.number().int().positive()]).nullish(),
    simSlot: z.number().int().min(0).max(99).nullish(),
    hintedProviderCode: z.string().max(40).nullish(),
    clientEventId: z.string().max(128).nullish(),
    retryCount: z.number().int().min(0).max(1000).nullish(),
    pendingEventCount: z.number().int().min(0).nullish(),
  })
  .passthrough();

// POST /api/v1/sms/events
smsRoutes.post('/events', deviceLimiter, requireDeviceHmac, (req, res) => {
  const parsed = singleSmsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: formatZodErrorMessage(parsed.error),
      details: parsed.error.flatten(),
    });
    return;
  }

  const db = getDb();
  try {
    const result = ingestSmsAndEvaluate(db, {
      deviceId: req.authDevice!.id,
      businessId: req.authDevice!.businessId,
      senderAddress: parsed.data.senderAddress,
      body: parsed.data.body,
      receivedAt: normalizeTimestamp(parsed.data.receivedAt)!,
      capturedAt: normalizeTimestamp(parsed.data.capturedAt),
      clientEventId: parsed.data.clientEventId ?? undefined,
      retryCount: parsed.data.retryCount ?? undefined,
      simSlot: parsed.data.simSlot ?? null,
      hintedProviderCode: parsed.data.hintedProviderCode ?? undefined,
    });

    markDeviceSynced(db, req.authDevice!.id, parsed.data.pendingEventCount ?? undefined);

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
    pendingEventCount: z.number().int().min(0).nullish(),
    events: z.array(singleSmsSchema).min(1).max(100),
  });
  const parsed = batchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: formatZodErrorMessage(parsed.error),
      details: parsed.error.flatten(),
    });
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
        receivedAt: normalizeTimestamp(item.receivedAt)!,
        capturedAt: normalizeTimestamp(item.capturedAt),
        clientEventId: item.clientEventId ?? undefined,
        retryCount: item.retryCount ?? undefined,
        simSlot: item.simSlot ?? null,
        hintedProviderCode: item.hintedProviderCode ?? undefined,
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
