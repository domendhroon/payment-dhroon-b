import { buildDeviceCanonicalString, computeHmacSha256, generateRandomToken } from './crypto.js';

export interface QueuedSmsEvent {
  clientEventId: string;
  senderAddress: string;
  body: string;
  receivedAt: string;
  capturedAt: string;
  simSlot?: number | null;
  hintedProviderCode?: string;
  retryCount: number;
  nextRetryAtMs: number;
  status: 'PENDING' | 'SYNCED' | 'PERMANENT_FAILURE';
  lastError?: string;
}

export interface PersistentOutboxStorage {
  load(): QueuedSmsEvent[];
  save(events: QueuedSmsEvent[]): void;
}

export function computeExponentialBackoffMs(
  retryCount: number,
  baseDelayMs = 1000,
  maxDelayMs = 300_000
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, retryCount - 1)));
  return Math.round(exp);
}

export type SyncTransportFn = (params: {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}) => Promise<{ status: number; body: Record<string, unknown> }>;

/**
 * Resilient Android Outbox Sync Engine:
 * - Persists captured SMS events before upload so reboot/app-kill never loses queued events
 * - Signs requests using fresh X-Timestamp & X-Nonce at upload time while preserving original receivedAt
 * - Retries failed syncs (network outage / 5xx downtime) using exponential backoff
 */
export class ResilientDeviceSyncClient {
  private deviceId: string;
  private hmacSecret: string;
  private storage: PersistentOutboxStorage;
  private transport: SyncTransportFn;

  constructor(params: {
    deviceId: string;
    hmacSecret: string;
    storage: PersistentOutboxStorage;
    transport: SyncTransportFn;
  }) {
    this.deviceId = params.deviceId;
    this.hmacSecret = params.hmacSecret;
    this.storage = params.storage;
    this.transport = params.transport;
  }

  enqueueSms(input: {
    clientEventId?: string;
    senderAddress: string;
    body: string;
    receivedAt: string;
    capturedAt?: string;
    simSlot?: number | null;
    hintedProviderCode?: string;
  }): QueuedSmsEvent {
    const queue = this.storage.load();
    const item: QueuedSmsEvent = {
      clientEventId: input.clientEventId || `evt_${generateRandomToken(8)}`,
      senderAddress: input.senderAddress,
      body: input.body,
      receivedAt: input.receivedAt,
      capturedAt: input.capturedAt || new Date().toISOString(),
      simSlot: input.simSlot ?? null,
      hintedProviderCode: input.hintedProviderCode,
      retryCount: 0,
      nextRetryAtMs: 0,
      status: 'PENDING',
    };
    queue.push(item);
    this.storage.save(queue);
    return item;
  }

  getPendingCount(): number {
    return this.storage.load().filter((e) => e.status === 'PENDING').length;
  }

  private signHeaders(method: string, path: string, body: unknown, timestampMs: number) {
    const timestamp = String(timestampMs);
    const nonce = generateRandomToken(12);
    const rawBody = body !== undefined ? JSON.stringify(body) : '';
    const canonical = buildDeviceCanonicalString({
      method,
      pathWithQuery: path,
      timestamp,
      nonce,
      rawBody,
    });
    return {
      'X-Device-Id': this.deviceId,
      'X-Timestamp': timestamp,
      'X-Nonce': nonce,
      'X-Signature': computeHmacSha256(this.hmacSecret, canonical),
    };
  }

  async flushPending(nowMs = Date.now()): Promise<{
    synced: number;
    retried: number;
    remainingPending: number;
    responses: Array<Record<string, unknown>>;
  }> {
    const queue = this.storage.load();
    const due = queue.filter((e) => e.status === 'PENDING' && e.nextRetryAtMs <= nowMs);
    if (due.length === 0) {
      return {
        synced: 0,
        retried: 0,
        remainingPending: queue.filter((e) => e.status === 'PENDING').length,
        responses: [],
      };
    }

    const payload = {
      pendingEventCount: queue.filter((e) => e.status === 'PENDING').length,
      events: due.map((e) => ({
        clientEventId: e.clientEventId,
        senderAddress: e.senderAddress,
        body: e.body,
        receivedAt: e.receivedAt,
        capturedAt: e.capturedAt,
        simSlot: e.simSlot,
        hintedProviderCode: e.hintedProviderCode,
        retryCount: e.retryCount,
      })),
    };

    const path = '/api/v1/sms/events/batch';
    const headers = this.signHeaders('POST', path, payload, nowMs);

    try {
      const res = await this.transport({ method: 'POST', path, headers, body: payload });
      if (res.status >= 200 && res.status < 300) {
        const results = (res.body.results as Array<Record<string, unknown>>) || [];
        for (const item of due) {
          const ack = results.find((r) => r.clientEventId === item.clientEventId);
          if (!ack || ack.acknowledged === true) {
            item.status = 'SYNCED';
          }
        }
        this.storage.save(queue);
        return {
          synced: due.length,
          retried: 0,
          remainingPending: queue.filter((e) => e.status === 'PENDING').length,
          responses: results,
        };
      }

      // Transient server error (429 / 5xx) -> schedule exponential backoff
      const isTransient = res.status === 429 || res.status >= 500;
      for (const item of due) {
        item.retryCount += 1;
        item.lastError = `HTTP ${res.status}`;
        if (!isTransient) {
          item.status = 'PERMANENT_FAILURE';
        } else {
          item.nextRetryAtMs = nowMs + computeExponentialBackoffMs(item.retryCount);
        }
      }
      this.storage.save(queue);
      return {
        synced: 0,
        retried: isTransient ? due.length : 0,
        remainingPending: queue.filter((e) => e.status === 'PENDING').length,
        responses: [],
      };
    } catch (err) {
      // Network / internet outage -> keep durable queue and apply exponential backoff
      const msg = err instanceof Error ? err.message : 'Network unavailable';
      for (const item of due) {
        item.retryCount += 1;
        item.lastError = msg;
        item.nextRetryAtMs = nowMs + computeExponentialBackoffMs(item.retryCount);
      }
      this.storage.save(queue);
      return {
        synced: 0,
        retried: due.length,
        remainingPending: queue.filter((e) => e.status === 'PENDING').length,
        responses: [],
      };
    }
  }
}
