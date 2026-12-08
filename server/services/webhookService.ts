import { DbInstance } from '../db/database.js';
import {
  computeHmacSha256,
  decryptSecret,
  generateId,
  timingSafeEqualStr,
  validateWebhookUrl,
} from '../utils/crypto.js';

export interface WebhookEventPayload {
  eventId: string;
  eventType: string;
  occurredAt: string;
  businessId: string;
  data: Record<string, unknown>;
}

const RETRY_DELAYS_SEC = [10, 60, 300, 1800, 3600];

export function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestampSec = Math.floor(Date.now() / 1000)
): { header: string; timestampSec: number; signature: string } {
  const signedPayload = `${timestampSec}.${rawBody}`;
  const signature = computeHmacSha256(secret, signedPayload);
  return {
    header: `t=${timestampSec},v1=${signature}`,
    timestampSec,
    signature,
  };
}

export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
  timestampHeader?: string | number
): { valid: boolean; reason?: string } {
  let ts: number;
  let sig: string | undefined;

  if (signatureHeader.includes('t=') && signatureHeader.includes('v1=')) {
    const parts = signatureHeader.split(',').reduce<Record<string, string>>((acc, item) => {
      const [k, v] = item.trim().split('=');
      if (k && v) acc[k] = v;
      return acc;
    }, {});
    ts = Number(parts.t);
    sig = parts.v1;
  } else {
    ts = Number(timestampHeader);
    sig = signatureHeader.trim().toLowerCase();
  }

  if (!Number.isFinite(ts) || !sig) {
    return { valid: false, reason: 'Malformed signature or timestamp header' };
  }
  if (Math.abs(nowSec - ts) > toleranceSec) {
    return { valid: false, reason: 'Webhook timestamp outside replay tolerance window' };
  }

  const expected = computeHmacSha256(secret, `${ts}.${rawBody}`).toLowerCase();
  if (!timingSafeEqualStr(sig.toLowerCase(), expected)) {
    return { valid: false, reason: 'Webhook HMAC signature mismatch' };
  }
  return { valid: true };
}

export function enqueueWebhookEvent(
  db: DbInstance,
  params: {
    businessId: string;
    integrationId?: string | null;
    eventId: string;
    eventType: string;
    data: Record<string, unknown>;
  }
): string[] {
  const integrations = params.integrationId
    ? (db
        .prepare(
          `SELECT id, business_id, webhook_url, allowed_events_json
           FROM integrations
           WHERE id = ? AND business_id = ? AND is_active = 1 AND webhook_url IS NOT NULL`
        )
        .all(params.integrationId, params.businessId) as Array<{
        id: string;
        business_id: string;
        webhook_url: string;
        allowed_events_json: string;
      }>)
    : (db
        .prepare(
          `SELECT id, business_id, webhook_url, allowed_events_json
           FROM integrations
           WHERE business_id = ? AND is_active = 1 AND webhook_url IS NOT NULL`
        )
        .all(params.businessId) as Array<{
        id: string;
        business_id: string;
        webhook_url: string;
        allowed_events_json: string;
      }>);

  const deliveryIds: string[] = [];
  const occurredAt = new Date().toISOString();

  for (const integration of integrations) {
    const allowed = JSON.parse(integration.allowed_events_json) as string[];
    if (!allowed.includes(params.eventType) && !allowed.includes('*')) {
      continue;
    }

    const payload: WebhookEventPayload = {
      eventId: params.eventId,
      eventType: params.eventType,
      occurredAt,
      businessId: params.businessId,
      data: params.data,
    };

    const id = generateId('whd');
    const info = db
      .prepare(
        `INSERT OR IGNORE INTO webhook_deliveries (
          id, integration_id, business_id, event_id, event_type, payload_json, target_url, status, next_retry_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', datetime('now'))`
      )
      .run(
        id,
        integration.id,
        params.businessId,
        params.eventId,
        params.eventType,
        JSON.stringify(payload),
        integration.webhook_url
      );

    if (info.changes > 0) {
      deliveryIds.push(id);
    }
  }

  return deliveryIds;
}

export async function dispatchWebhookDelivery(
  db: DbInstance,
  deliveryId: string
): Promise<{ status: string; httpStatus?: number; error?: string }> {
  const delivery = db
    .prepare(
      `SELECT d.*, i.webhook_secret_enc
       FROM webhook_deliveries d
       JOIN integrations i ON i.id = d.integration_id
       WHERE d.id = ?`
    )
    .get(deliveryId) as
    | {
        id: string;
        integration_id: string;
        event_id: string;
        event_type: string;
        payload_json: string;
        target_url: string;
        attempts: number;
        webhook_secret_enc: string | null;
      }
    | undefined;

  if (!delivery) {
    return { status: 'NOT_FOUND', error: 'Delivery not found' };
  }

  const urlCheck = validateWebhookUrl(delivery.target_url);
  if (!urlCheck.valid) {
    db.prepare(
      `UPDATE webhook_deliveries
       SET status = 'DEAD_LETTER', attempts = attempts + 1, last_error = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(urlCheck.reason || 'Blocked webhook URL', delivery.id);
    return { status: 'DEAD_LETTER', error: urlCheck.reason };
  }

  const secret = delivery.webhook_secret_enc
    ? decryptSecret(delivery.webhook_secret_enc)
    : 'unconfigured';
  const { header, timestampSec, signature } = signWebhookPayload(delivery.payload_json, secret);

  const attemptNum = delivery.attempts + 1;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(delivery.target_url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        'X-DHROON-TIMESTAMP': String(timestampSec),
        'X-DHROON-SIGNATURE': signature,
        'X-DHROON-EVENT-ID': delivery.event_id,
        'X-DHROON-EVENT-TYPE': delivery.event_type,
        'X-PayLedger-Event-Id': delivery.event_id,
        'X-PayLedger-Event-Type': delivery.event_type,
        'X-PayLedger-Timestamp': String(timestampSec),
        'X-PayLedger-Signature': header,
      },
      body: delivery.payload_json,
      signal: controller.signal,
    });
    clearTimeout(timeout);

    const responseText = (await res.text()).slice(0, 1000);
    if (res.ok) {
      db.prepare(
        `UPDATE webhook_deliveries
         SET status = 'DELIVERED', attempts = ?, last_http_status = ?, response_body = ?,
             last_error = NULL, delivered_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(attemptNum, res.status, responseText, delivery.id);
      return { status: 'DELIVERED', httpStatus: res.status };
    }

    const isDead = attemptNum >= RETRY_DELAYS_SEC.length;
    const delaySec = RETRY_DELAYS_SEC[Math.min(attemptNum - 1, RETRY_DELAYS_SEC.length - 1)];
    const nextRetry = isDead ? null : new Date(Date.now() + delaySec * 1000).toISOString();

    db.prepare(
      `UPDATE webhook_deliveries
       SET status = ?, attempts = ?, last_http_status = ?, response_body = ?,
           last_error = ?, next_retry_at = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      isDead ? 'DEAD_LETTER' : 'FAILED',
      attemptNum,
      res.status,
      responseText,
      `HTTP ${res.status}`,
      nextRetry,
      delivery.id
    );
    return { status: isDead ? 'DEAD_LETTER' : 'FAILED', httpStatus: res.status };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    const isDead = attemptNum >= RETRY_DELAYS_SEC.length;
    const delaySec = RETRY_DELAYS_SEC[Math.min(attemptNum - 1, RETRY_DELAYS_SEC.length - 1)];
    const nextRetry = isDead ? null : new Date(Date.now() + delaySec * 1000).toISOString();

    db.prepare(
      `UPDATE webhook_deliveries
       SET status = ?, attempts = ?, last_error = ?, next_retry_at = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(isDead ? 'DEAD_LETTER' : 'FAILED', attemptNum, msg, nextRetry, delivery.id);
    return { status: isDead ? 'DEAD_LETTER' : 'FAILED', error: msg };
  }
}

export async function processPendingWebhooks(db: DbInstance, limit = 10): Promise<number> {
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare(
      `SELECT id FROM webhook_deliveries
       WHERE status IN ('PENDING', 'FAILED')
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
       ORDER BY created_at ASC
       LIMIT ?`
    )
    .all(nowIso, limit) as Array<{ id: string }>;

  for (const row of rows) {
    await dispatchWebhookDelivery(db, row.id);
  }
  return rows.length;
}
