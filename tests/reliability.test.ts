import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { createDatabase, DbInstance, setDbForTesting } from '../server/db/database.js';
import {
  buildDeviceCanonicalString,
  computeHmacSha256,
  generateRandomToken,
} from '../server/utils/crypto.js';
import {
  computeExponentialBackoffMs,
  PersistentOutboxStorage,
  QueuedSmsEvent,
  ResilientDeviceSyncClient,
} from '../server/utils/syncQueueClient.js';

function signDeviceHeaders(params: {
  deviceId: string;
  secret: string;
  method: string;
  path: string;
  body?: unknown;
  timestampMs?: number;
  nonce?: string;
}) {
  const timestamp = String(params.timestampMs ?? Date.now());
  const nonce = params.nonce ?? generateRandomToken(12);
  const rawBody = params.body !== undefined ? JSON.stringify(params.body) : '';
  const canonical = buildDeviceCanonicalString({
    method: params.method,
    pathWithQuery: params.path,
    timestamp,
    nonce,
    rawBody,
  });
  const signature = computeHmacSha256(params.secret, canonical);
  return {
    'X-Device-Id': params.deviceId,
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Signature': signature,
  };
}

function createDiskBackedMemoryStorage(): PersistentOutboxStorage & { dump(): string } {
  let serialized = '[]';
  return {
    load(): QueuedSmsEvent[] {
      return JSON.parse(serialized) as QueuedSmsEvent[];
    },
    save(events: QueuedSmsEvent[]): void {
      serialized = JSON.stringify(events);
    },
    dump(): string {
      return serialized;
    },
  };
}

describe('Dhroon PayLedger Reliability, Delayed SMS, Strict Verification & Monitoring Suite', () => {
  let db: DbInstance;
  let app: ReturnType<typeof createApp>;
  let adminToken: string;
  let bizId: string;
  let extKey: string;
  let accBkashId: string;
  let accUnverifiedId: string;
  let device1Id: string;
  let device1Secret: string;
  let device2Id: string;
  let device2Secret: string;

  beforeAll(async () => {
    db = createDatabase(':memory:');
    setDbForTesting(db);
    app = createApp();

    const bootRes = await request(app).post('/api/v1/auth/bootstrap').send({
      email: 'reliability-admin@payledger.test',
      fullName: 'Reliability Admin',
      password: 'StrongPassword#2026',
    });
    expect(bootRes.status).toBe(201);
    adminToken = bootRes.body.token;

    const bizRes = await request(app)
      .post('/api/v1/admin/businesses')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'RELIABLE_BIZ', name: 'Reliable Commerce BD' });
    expect(bizRes.status).toBe(201);
    bizId = bizRes.body.business.id;

    // Enroll and approve 2 Android gateway devices
    for (let i = 1; i <= 2; i++) {
      const pairRes = await request(app)
        .post('/api/v1/admin/devices/pairing-token')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ businessId: bizId, label: `Gateway-${i}` });
      expect(pairRes.status).toBe(201);

      const enrollRes = await request(app).post('/api/v1/devices/enroll').send({
        pairingToken: pairRes.body.pairingToken,
        deviceUid: `ANDROID-REL-00${i}`,
        deviceName: `Gateway Phone ${i}`,
        appVersion: '2.1.0',
      });
      expect(enrollRes.status).toBe(201);

      const approveRes = await request(app)
        .post(`/api/v1/admin/devices/${enrollRes.body.deviceId}/approve`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(approveRes.status).toBe(200);

      if (i === 1) {
        device1Id = enrollRes.body.deviceId;
        device1Secret = enrollRes.body.hmacSecret;
      } else {
        device2Id = enrollRes.body.deviceId;
        device2Secret = enrollRes.body.hmacSecret;
      }
    }

    // Verified active bKash account
    const accRes = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: bizId,
        providerCode: 'BKASH',
        accountNumber: '01799001122',
        accountHolderName: 'Reliable Merchant',
        accountType: 'MERCHANT',
        deviceId: device1Id,
        simSlot: 0,
      });
    expect(accRes.status).toBe(201);
    accBkashId = accRes.body.account.id;

    // Unverified Nagad account (for strict verification failure testing)
    const unvRes = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: bizId,
        providerCode: 'NAGAD',
        accountNumber: '01888001122',
        accountHolderName: 'Unverified Merchant',
        accountType: 'PERSONAL',
        deviceId: device1Id,
        simSlot: 1,
      });
    expect(unvRes.status).toBe(201);
    accUnverifiedId = unvRes.body.account.id;
    db.prepare(`UPDATE receiving_accounts SET verification_status = 'UNVERIFIED' WHERE id = ?`).run(
      accUnverifiedId
    );

    const intRes = await request(app)
      .post('/api/v1/admin/integrations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ businessId: bizId, name: 'Checkout Engine' });
    expect(intRes.status).toBe(201);
    extKey = intRes.body.apiKey;
  });

  it('1. Delayed SMS delivery preserves original receivedAt/capturedAt vs ingestedAt and is NOT rejected as stale', async () => {
    const invRes = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({
        businessRef: 'ORD-DELAY-01',
        expectedAmountMinor: 85000,
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
      });
    expect(invRes.status).toBe(201);
    const invoiceRef = invRes.body.invoice.invoice_ref;

    // Customer submits attempt with TxID
    await request(app)
      .post(`/api/v1/integrations/ext/invoices/${invoiceRef}/attempts`)
      .set('X-Api-Key', extKey)
      .send({
        providerCode: 'BKASH',
        senderNumber: '01712345678',
        submittedTxId: 'BKDELAY991',
      });

    // SMS originally arrived 6 hours ago while phone had no mobile data
    const sixHoursAgo = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
    const capturedLater = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
    const smsBody = {
      clientEventId: 'evt-delay-01',
      senderAddress: 'bKash',
      body: 'You have received Tk 850.00 from 01712345678. Fee Tk 0.00. TrxID BKDELAY991',
      receivedAt: sixHoursAgo,
      capturedAt: capturedLater,
      simSlot: 0,
      pendingEventCount: 0,
    };

    const headers = signDeviceHeaders({
      deviceId: device1Id,
      secret: device1Secret,
      method: 'POST',
      path: '/api/v1/sms/events',
      body: smsBody,
    });

    const res = await request(app).post('/api/v1/sms/events').set(headers).send(smsBody);
    expect(res.status).toBe(201);
    expect(res.body.syncStatus).toBe('SYNCED');
    expect(res.body.paymentStatus).toBe('SUCCESSFUL');
    expect(res.body.isDelayed).toBe(true);
    expect(res.body.receivedAt).toBe(sixHoursAgo);
    expect(new Date(res.body.ingestedAt).getTime()).toBeGreaterThan(new Date(sixHoursAgo).getTime());

    const row = db
      .prepare('SELECT received_at, captured_at, ingested_at, is_delayed, sync_status FROM sms_events WHERE id = ?')
      .get(res.body.smsEventId) as {
      received_at: string;
      captured_at: string;
      ingested_at: string;
      is_delayed: number;
      sync_status: string;
    };
    expect(row.received_at).toBe(sixHoursAgo);
    expect(row.captured_at).toBe(capturedLater);
    expect(row.is_delayed).toBe(1);
    expect(row.sync_status).toBe('SYNCED');

    const statusRes = await request(app)
      .get(`/api/v1/integrations/ext/invoices/${invoiceRef}/status`)
      .set('X-Api-Key', extKey);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.status).toBe('PAID');
    expect(statusRes.body.payment_status).toBe('SUCCESSFUL');
  });

  it('2. Internet outage + Backend downtime (503) trigger exponential backoff retries and recover without loss', async () => {
    let networkOnline = false;
    let backendHealthy = false;
    const outbox = createDiskBackedMemoryStorage();

    const transport = async (req: {
      method: string;
      path: string;
      headers: Record<string, string>;
      body: unknown;
    }) => {
      if (!networkOnline) {
        throw new Error('ECONNREFUSED: Internet connection offline');
      }
      if (!backendHealthy) {
        return { status: 503, body: { error: 'SERVICE_UNAVAILABLE' } };
      }
      const res = await request(app).post(req.path).set(req.headers).send(req.body as object);
      return { status: res.status, body: res.body as Record<string, unknown> };
    };

    const client = new ResilientDeviceSyncClient({
      deviceId: device1Id,
      hmacSecret: device1Secret,
      storage: outbox,
      transport,
    });

    const originalReceivedAt = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    client.enqueueSms({
      clientEventId: 'evt-outage-01',
      senderAddress: 'bKash',
      body: 'You have received Tk 300.00 from 01755556666. Fee Tk 0.00. TrxID BKOUTAGE01',
      receivedAt: originalReceivedAt,
      simSlot: 0,
    });

    const t0 = Date.now();
    // Attempt 1 during internet outage -> retryCount=1, nextRetryAt = t0 + 1000ms
    const r1 = await client.flushPending(t0);
    expect(r1.synced).toBe(0);
    expect(r1.retried).toBe(1);
    expect(r1.remainingPending).toBe(1);
    expect(outbox.load()[0].retryCount).toBe(1);
    expect(outbox.load()[0].nextRetryAtMs).toBe(t0 + computeExponentialBackoffMs(1));

    // Flush too early (before backoff expires) -> skipped
    const rEarly = await client.flushPending(t0 + 500);
    expect(rEarly.retried).toBe(0);

    // Internet comes back, but backend returns 503 downtime -> retryCount=2, backoff=2000ms
    networkOnline = true;
    const t1 = t0 + 1000;
    const r2 = await client.flushPending(t1);
    expect(r2.synced).toBe(0);
    expect(r2.retried).toBe(1);
    expect(outbox.load()[0].retryCount).toBe(2);
    expect(outbox.load()[0].nextRetryAtMs).toBe(t1 + computeExponentialBackoffMs(2));

    // Backend recovers -> sync succeeds with fresh HMAC timestamp & preserved receivedAt
    backendHealthy = true;
    const t2 = t1 + 2000;
    const r3 = await client.flushPending(t2);
    expect(r3.synced).toBe(1);
    expect(r3.remainingPending).toBe(0);
    expect(r3.responses[0].syncStatus).toBe('SYNCED');
    // No matching invoice yet, so paymentStatus MUST remain PENDING_VERIFICATION (not SUCCESSFUL!)
    expect(r3.responses[0].paymentStatus).toBe('PENDING_VERIFICATION');
    expect(r3.responses[0].receivedAt).toBe(originalReceivedAt);
  });

  it('3. Device reboot & application termination survive via persistent outbox and record lastRebootAt', async () => {
    const persistentStorage = createDiskBackedMemoryStorage();

    // Instance A captures SMS while offline, then process is killed / phone reboots
    const preRebootClient = new ResilientDeviceSyncClient({
      deviceId: device1Id,
      hmacSecret: device1Secret,
      storage: persistentStorage,
      transport: async () => {
        throw new Error('Device rebooting');
      },
    });
    const smsTime = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    preRebootClient.enqueueSms({
      clientEventId: 'evt-reboot-01',
      senderAddress: 'bKash',
      body: 'You have received Tk 450.00 from 01733334444. Fee Tk 0.00. TrxID BKREBOOT01',
      receivedAt: smsTime,
      simSlot: 0,
    });
    await preRebootClient.flushPending(Date.now());
    expect(JSON.parse(persistentStorage.dump())).toHaveLength(1);

    // Simulate reboot: report heartbeat with lastRebootAt and spin up brand new client reading persistentStorage
    const rebootAt = new Date().toISOString();
    const hbBody = {
      batteryPct: 88,
      networkType: '4G',
      pendingEventCount: 1,
      lastRebootAt: rebootAt,
    };
    const hbRes = await request(app)
      .post('/api/v1/devices/heartbeat')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/devices/heartbeat',
          body: hbBody,
        })
      )
      .send(hbBody);
    expect(hbRes.status).toBe(200);
    expect(hbRes.body.health.lastRebootAt).toBe(rebootAt);
    expect(hbRes.body.health.pendingEventCount).toBe(1);

    const postRebootClient = new ResilientDeviceSyncClient({
      deviceId: device1Id,
      hmacSecret: device1Secret,
      storage: persistentStorage,
      transport: async (req) => {
        const res = await request(app).post(req.path).set(req.headers).send(req.body as object);
        return { status: res.status, body: res.body as Record<string, unknown> };
      },
    });

    const flushRes = await postRebootClient.flushPending(Date.now() + 10_000);
    expect(flushRes.synced).toBe(1);
    expect(flushRes.remainingPending).toBe(0);
    expect(flushRes.responses[0].syncStatus).toBe('SYNCED');
    expect(flushRes.responses[0].receivedAt).toBe(smsTime);
  });

  it('4. Duplicate clientEventId retries and concurrent multi-device sync produce zero duplicate transactions', async () => {
    const smsPayload = {
      clientEventId: 'evt-conc-same',
      senderAddress: 'bKash',
      body: 'You have received Tk 600.00 from 01777778888. Fee Tk 0.00. TrxID BKCONC999',
      receivedAt: new Date(Date.now() - 5000).toISOString(),
      simSlot: 0,
    };
    const smsPayloadDev2 = {
      ...smsPayload,
      clientEventId: 'evt-conc-dev2',
    };

    const [res1, res2, res1Dup] = await Promise.all([
      request(app)
        .post('/api/v1/sms/events')
        .set(
          signDeviceHeaders({
            deviceId: device1Id,
            secret: device1Secret,
            method: 'POST',
            path: '/api/v1/sms/events',
            body: smsPayload,
          })
        )
        .send(smsPayload),
      request(app)
        .post('/api/v1/sms/events')
        .set(
          signDeviceHeaders({
            deviceId: device2Id,
            secret: device2Secret,
            method: 'POST',
            path: '/api/v1/sms/events',
            body: smsPayloadDev2,
          })
        )
        .send(smsPayloadDev2),
      request(app)
        .post('/api/v1/sms/events')
        .set(
          signDeviceHeaders({
            deviceId: device1Id,
            secret: device1Secret,
            method: 'POST',
            path: '/api/v1/sms/events',
            body: smsPayload,
          })
        )
        .send(smsPayload),
    ]);

    expect([res1.status, res2.status, res1Dup.status]).toContain(201);
    const statuses = [res1.body.syncStatus, res2.body.syncStatus, res1Dup.body.syncStatus];
    expect(statuses.filter((s) => s === 'SYNCED')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'DUPLICATE')).toHaveLength(2);

    const txCount = (
      db
        .prepare(`SELECT COUNT(*) as cnt FROM transactions WHERE external_tx_id = 'BKCONC999'`)
        .get() as { cnt: number }
    ).cnt;
    expect(txCount).toBe(1);
  });

  it('5. Strict verification blocks outgoing SMS, unverified receiving accounts, and missing TxID auto-approval', async () => {
    // 5a. Outgoing Cash Out SMS cannot settle an invoice
    const invOutRes = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({
        businessRef: 'ORD-OUTGOING-01',
        expectedAmountMinor: 50000,
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
      });
    expect(invOutRes.status).toBe(201);
    const invOutRef = invOutRes.body.invoice.invoice_ref;

    const outgoingSms = {
      clientEventId: 'evt-outgoing-01',
      senderAddress: 'bKash',
      body: 'Cash Out Tk 500.00 to 01799990000 successful. Fee Tk 5.00. TrxID BKOUT500X',
      receivedAt: new Date().toISOString(),
    };
    const outSmsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: outgoingSms,
        })
      )
      .send(outgoingSms);
    expect(outSmsRes.status).toBe(201);
    expect(outSmsRes.body.syncStatus).toBe('SYNCED');
    expect(outSmsRes.body.paymentStatus).toBe('REJECTED');

    const outAttempt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${invOutRef}/attempts`)
      .set('X-Api-Key', extKey)
      .send({
        providerCode: 'BKASH',
        senderNumber: '01799990000',
        submittedTxId: 'BKOUT500X',
      });
    expect(outAttempt.status).toBe(201);
    expect(outAttempt.body.invoice.status).not.toBe('PAID');
    expect(outAttempt.body.invoice.payment_status).toBe('REVIEW_REQUIRED');

    // 5b. Unverified receiving account rejects SMS ingestion cleanly into REVIEW_REQUIRED
    const unverifiedSms = {
      clientEventId: 'evt-unverified-acc',
      senderAddress: 'NAGAD',
      body: 'Money Received. Amount: Tk 700.00 Sender: 01811223344 TxnID: NGUNV700',
      receivedAt: new Date().toISOString(),
    };
    const unvRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: unverifiedSms,
        })
      )
      .send(unverifiedSms);
    expect(unvRes.status).toBe(200);
    expect(unvRes.body.syncStatus).toBe('FAILED');
    expect(unvRes.body.paymentStatus).toBe('REVIEW_REQUIRED');

    // 5c. Missing TxID with matching sender & amount MUST NOT auto-approve; stays REVIEW_REQUIRED
    const invNoTxRes = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({
        businessRef: 'ORD-NOTX-01',
        expectedAmountMinor: 40000,
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
      });
    const invNoTxRef = invNoTxRes.body.invoice.invoice_ref;

    const matchingSms = {
      clientEventId: 'evt-notx-sms',
      senderAddress: 'bKash',
      body: 'You have received Tk 400.00 from 01744445555. Fee Tk 0.00. TrxID BKREAL400',
      receivedAt: new Date().toISOString(),
    };
    await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: matchingSms,
        })
      )
      .send(matchingSms);

    const noTxAttempt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${invNoTxRef}/attempts`)
      .set('X-Api-Key', extKey)
      .send({
        providerCode: 'BKASH',
        senderNumber: '01744445555',
      });
    expect(noTxAttempt.status).toBe(201);
    expect(noTxAttempt.body.invoice.status).toBe('MANUAL_VERIFICATION_PENDING');
    expect(noTxAttempt.body.invoice.payment_status).toBe('REVIEW_REQUIRED');
  });

  it('6. Configurable device offline alert threshold fires DEVICE_OFFLINE once and clears upon heartbeat recovery', async () => {
    const patchRes = await request(app)
      .patch(`/api/v1/admin/devices/${device2Id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ offlineThresholdSec: 30 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.device.offline_threshold_sec).toBe(30);

    // Backdate device2 heartbeat 2 minutes ago
    const twoMinAgo = new Date(Date.now() - 120 * 1000).toISOString();
    db.prepare(`UPDATE android_devices SET last_heartbeat_at = ?, offline_alert_sent_at = NULL WHERE id = ?`).run(
      twoMinAgo,
      device2Id
    );

    const check1 = await request(app)
      .post('/api/v1/admin/devices/check-offline')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(check1.status).toBe(200);
    const dev2Alert = (check1.body.offlineAlertsTriggered as Array<Record<string, unknown>>).find(
      (a) => a.deviceId === device2Id
    );
    expect(dev2Alert).toBeDefined();
    expect(Number(dev2Alert!.offlineDurationSec)).toBeGreaterThanOrEqual(115);

    // Second sweep during the same outage must NOT duplicate the alert
    const check2 = await request(app)
      .post('/api/v1/admin/devices/check-offline')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(check2.status).toBe(200);
    const dupAlert = (check2.body.offlineAlertsTriggered as Array<Record<string, unknown>>).find(
      (a) => a.deviceId === device2Id
    );
    expect(dupAlert).toBeUndefined();

    // Device reconnects with heartbeat -> marked ONLINE again & offline_alert_sent_at cleared
    const hbBody = { batteryPct: 95, networkType: 'WIFI', pendingEventCount: 0 };
    const hbRes = await request(app)
      .post('/api/v1/devices/heartbeat')
      .set(
        signDeviceHeaders({
          deviceId: device2Id,
          secret: device2Secret,
          method: 'POST',
          path: '/api/v1/devices/heartbeat',
          body: hbBody,
        })
      )
      .send(hbBody);
    expect(hbRes.status).toBe(200);
    expect(hbRes.body.health.isOnline).toBe(true);

    const listRes = await request(app)
      .get('/api/v1/admin/devices')
      .set('Authorization', `Bearer ${adminToken}`);
    const dev2Row = (listRes.body.devices as Array<Record<string, unknown>>).find(
      (d) => d.id === device2Id
    ) as { reliability: { isOnline: boolean } };
    expect(dev2Row.reliability.isOnline).toBe(true);
  });

  it('7. Pairing codes stay valid until deleted by admin and allow re-enrolling PENDING_APPROVAL devices', async () => {
    const issueRes = await request(app)
      .post('/api/v1/admin/devices/pairing-token')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ businessId: bizId, label: 'Persistent Counter Phone' });
    expect(issueRes.status).toBe(201);
    expect(issueRes.body.neverExpires).toBe(true);
    expect(issueRes.body.expiresAt).toBeNull();
    const tokenId = issueRes.body.pairingTokenId as string;
    const pairingToken = issueRes.body.pairingToken as string;

    const listTokens = await request(app)
      .get('/api/v1/admin/devices/pairing-tokens')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listTokens.status).toBe(200);
    expect((listTokens.body.pairingTokens as Array<{ id: string }>).some((t) => t.id === tokenId)).toBe(true);

    // First enroll (using snake_case + null optional fields)
    const enroll1 = await request(app).post('/api/v1/devices/enroll').send({
      pairing_token: pairingToken,
      device_id: 'VIVO-REENROLL-UID-01',
      device_label: 'vivo V2430',
      app_version: null,
      sim_info: [{ slot: -1, subscriptionId: 5, carrier: null, number: null }],
    });
    expect(enroll1.status).toBe(201);
    expect(enroll1.body.status).toBe('PENDING_APPROVAL');

    // Re-enroll same PENDING_APPROVAL device with the same non-deleted pairing code
    const enroll2 = await request(app).post('/api/v1/devices/enroll').send({
      pairingToken,
      deviceUid: 'VIVO-REENROLL-UID-01',
      deviceName: 'vivo V2430',
    });
    expect(enroll2.status).toBe(201);
    expect(enroll2.body.deviceId).toBe(enroll1.body.deviceId);
    expect(enroll2.body.hmacSecret).not.toBe(enroll1.body.hmacSecret);

    // Admin deletes the pairing code -> subsequent enrollments fail
    const delRes = await request(app)
      .delete(`/api/v1/admin/devices/pairing-tokens/${tokenId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);

    const enrollAfterDelete = await request(app).post('/api/v1/devices/enroll').send({
      pairingToken,
      deviceUid: 'VIVO-REENROLL-UID-02',
      deviceName: 'Another Phone',
    });
    expect(enrollAfterDelete.status).toBe(400);
    expect(enrollAfterDelete.body.error).toBe('INVALID_PAIRING_TOKEN');
  });

  it('8. Admin sms-events exposes UNPARSED, missing-account FAILED, and PARSED SMS (with OTP redaction & Android aliases)', async () => {
    // 8a. Send unrecognized SMS + OTP SMS + bKash merchant payment SMS with alias fields & simSlot: -1
    const unparsedPayload = {
      sender: 'PROMO',
      message: 'Special Eid discount 20% off all items today!',
      timestamp: Date.now(),
      simSlot: -1,
    };
    const unparsedRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: unparsedPayload,
        })
      )
      .send(unparsedPayload);
    expect(unparsedRes.status).toBe(200);
    expect(unparsedRes.body.acknowledged).toBe(true);
    expect(unparsedRes.body.syncStatus).toBe('UNPARSED');

    const otpPayload = {
      senderAddress: 'bKash',
      body: 'Your bKash verification code OTP is 123456. Never share it.',
      receivedAt: new Date().toISOString(),
    };
    const otpRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: otpPayload,
        })
      )
      .send(otpPayload);
    expect(otpRes.status).toBe(200);

    const merchantSms = {
      senderAddress: 'bKash',
      body: 'You have received payment of Tk 250.00 from 01722334455. Ref INV99. TrxID BKMERCH250',
      receivedAt: new Date().toISOString(),
      simSlot: -1,
    };
    const merchRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: merchantSms,
        })
      )
      .send(merchantSms);
    expect(merchRes.status).toBe(201);
    expect(merchRes.body.syncStatus).toBe('SYNCED');

    const logsRes = await request(app)
      .get('/api/v1/admin/sms-events')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(logsRes.status).toBe(200);

    const events = logsRes.body.smsEvents as Array<Record<string, unknown>>;
    expect(events.some((e) => e.status === 'UNPARSED')).toBe(true);
    expect(events.some((e) => e.status === 'FAILED')).toBe(true);
    expect(events.some((e) => e.status === 'PARSED')).toBe(true);
    const otpEvent = events.find((e) => String(e.sms_preview || '').includes('Redacted'));
    expect(otpEvent).toBeDefined();
    const merchEvent = events.find((e) => (e.parsed as Record<string, unknown> | null)?.externalTxId === 'BKMERCH250');
    expect(merchEvent).toBeDefined();

    // Verify synced_sms_count appears on /admin/devices
    const devListRes = await request(app)
      .get('/api/v1/admin/devices')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(devListRes.status).toBe(200);
    const dev1 = (devListRes.body.devices as Array<Record<string, unknown>>).find((d) => d.id === device1Id);
    expect(Number(dev1?.synced_sms_count)).toBeGreaterThanOrEqual(3);

    // Verify expanded bKash colon TrxID format parses cleanly via /admin/providers/test-parse
    const colonTest = await request(app)
      .post('/api/v1/admin/providers/test-parse')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        senderAddress: 'bKash',
        body: 'Payment of Tk 350.00 received from 01755667788. Ref ORD1. TrxID: BKCOLON350',
      });
    expect(colonTest.status).toBe(200);
    expect(colonTest.body.parsed.matched).toBe(true);
    expect(colonTest.body.parsed.providerCode).toBe('BKASH');
    expect(colonTest.body.parsed.externalTxId).toBe('BKCOLON350');
  });

  it('9. Hosted Checkout API returns sanitized public payload, checkoutUrl, excludes unverified accounts, and auto-expires overdue invoices', async () => {
    const extInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({
        businessRef: 'ORD-CHK-ANY-01',
        expectedAmountMinor: 42000,
      });
    expect(extInv.status).toBe(201);
    const invoiceRef = extInv.body.invoice.invoice_ref as string;
    expect(extInv.body.checkoutPath).toBe(`/pay/${encodeURIComponent(invoiceRef)}`);
    expect(typeof extInv.body.checkoutUrl).toBe('string');

    const chkGet = await request(app).get(`/api/v1/checkout/${invoiceRef}`);
    expect(chkGet.status).toBe(200);
    expect(chkGet.body.invoice.invoiceRef).toBe(invoiceRef);
    expect(chkGet.body.invoice.businessName).toBe('Reliable Commerce BD');
    expect(chkGet.body.invoice.expectedAmountMinor).toBe(42000);
    expect(chkGet.body.invoice.status).toBe('UNPAID');
    expect(chkGet.body.invoice.lockedProviderCode).toBeNull();

    const options = chkGet.body.paymentOptions as Array<{
      providerCode: string;
      accounts: Array<{ id: string }>;
    }>;
    // Verified bKash account is included; unverified Nagad account MUST NOT be exposed
    const bkashOption = options.find((o) => o.providerCode === 'BKASH');
    expect(bkashOption).toBeDefined();
    expect(bkashOption?.accounts.some((a) => a.id === accBkashId)).toBe(true);
    expect(options.some((o) => o.accounts.some((a) => a.id === accUnverifiedId))).toBe(false);

    // Overdue invoice auto-transitions to EXPIRED on public GET and rejects submit
    const expInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({
        businessRef: 'ORD-CHK-EXP-01',
        expectedAmountMinor: 15000,
      });
    expect(expInv.status).toBe(201);
    const expRef = expInv.body.invoice.invoice_ref as string;
    db.prepare(`UPDATE invoices SET expires_at = ? WHERE invoice_ref = ?`).run(
      new Date(Date.now() - 60_000).toISOString(),
      expRef
    );

    const expGet = await request(app).get(`/api/v1/checkout/${expRef}`);
    expect(expGet.status).toBe(200);
    expect(expGet.body.invoice.status).toBe('EXPIRED');

    const expSubmit = await request(app)
      .post(`/api/v1/checkout/${expRef}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
        senderNumber: '01733445566',
        submittedTxId: 'EXPTEST99',
      });
    expect(expSubmit.status).toBe(400);
  });

  it('10. Hosted Checkout submission verifies TrxID immediately, supports delayed SMS polling, and enforces locked methods', async () => {
    // 10a. Locked bKash invoice rejects wrong providerCode or unverified receivingAccountId
    const invImmed = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({
        businessRef: 'ORD-CHK-LOCK-01',
        expectedAmountMinor: 42000,
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
      });
    expect(invImmed.status).toBe(201);
    const refImmed = invImmed.body.invoice.invoice_ref as string;

    const wrongProviderRes = await request(app)
      .post(`/api/v1/checkout/${refImmed}/submit`)
      .send({
        providerCode: 'NAGAD',
        senderNumber: '01733445566',
        submittedTxId: 'WRONGPROV1',
      });
    expect(wrongProviderRes.status).toBe(400);
    expect(wrongProviderRes.body.error).toBe('PROVIDER_LOCKED');

    const unownedAccRes = await request(app)
      .post(`/api/v1/checkout/${refImmed}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: accUnverifiedId,
        senderNumber: '01733445566',
        submittedTxId: 'BADACC1',
      });
    expect(unownedAccRes.status).toBe(400);
    expect(unownedAccRes.body.error).toBe('ACCOUNT_LOCKED');

    // Sync bKash SMS first -> immediate AUTO_PAID upon customer TrxID submit
    const smsImmed = {
      senderAddress: 'bKash',
      body: 'You have received payment of Tk 420.00 from 01733445566. TrxID BKCHKIMMED1',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const smsRes1 = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsImmed,
        })
      )
      .send(smsImmed);
    expect(smsRes1.status).toBe(201);

    const chkSub1 = await request(app)
      .post(`/api/v1/checkout/${refImmed}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
        senderNumber: '01733445566',
        submittedTxId: 'BKCHKIMMED1',
      });
    expect(chkSub1.status).toBe(201);
    expect(chkSub1.body.verificationOutcome).toBe('AUTO_PAID');
    expect(chkSub1.body.invoice.status).toBe('PAID');
    expect(chkSub1.body.invoice.settledTxId).toBe('BKCHKIMMED1');

    // 10b. Submit before SMS arrives -> AUTO_VERIFICATION_PENDING -> delayed SMS reconciles -> polling returns PAID
    const invPoll = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({
        businessRef: 'ORD-CHK-POLL-02',
        expectedAmountMinor: 61000,
      });
    expect(invPoll.status).toBe(201);
    const refPoll = invPoll.body.invoice.invoice_ref as string;

    const chkSub2 = await request(app)
      .post(`/api/v1/checkout/${refPoll}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
        senderNumber: '01744556677',
        submittedTxId: 'BKCHKPOLL2',
      });
    expect(chkSub2.status).toBe(201);
    expect(chkSub2.body.verificationOutcome).toBe('AUTO_PENDING_SMS');
    expect(chkSub2.body.invoice.status).toBe('AUTO_VERIFICATION_PENDING');

    const smsDelayed = {
      senderAddress: 'bKash',
      body: 'You have received payment of Tk 610.00 from 01744556677. TrxID BKCHKPOLL2',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const smsRes2 = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsDelayed,
        })
      )
      .send(smsDelayed);
    expect(smsRes2.status).toBe(201);

    const pollGet = await request(app).get(`/api/v1/checkout/${refPoll}`);
    expect(pollGet.status).toBe(200);
    expect(pollGet.body.invoice.status).toBe('PAID');
    expect(pollGet.body.invoice.settledTxId).toBe('BKCHKPOLL2');
  });

  it('11. Handles out-of-range SMS timestamps, delayed expired invoice webhooks, and underpaid SMS status cleanly', async () => {
    // 11a. Out-of-range numeric timestamp returns 400 VALIDATION_ERROR cleanly
    const badTsBody = {
      senderAddress: 'bKash',
      body: 'You have received Tk 200.00 from 01711112222. TrxID BKBADTS11',
      receivedAt: 9e15,
    };
    const badTsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: badTsBody,
        })
      )
      .send(badTsBody);
    expect(badTsRes.status).toBe(400);
    expect(badTsRes.body.error).toBe('VALIDATION_ERROR');

    // 11b. Delayed SMS for expired AUTO_VERIFICATION_PENDING invoice marks REJECTED and enqueues invoice.expired
    const expAutoInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({ businessRef: 'ORD-EXP-AUTO-11', expectedAmountMinor: 35000 });
    expect(expAutoInv.status).toBe(201);
    const expRef = expAutoInv.body.invoice.invoice_ref as string;
    const expId = expAutoInv.body.invoice.id as string;

    const expSub = await request(app)
      .post(`/api/v1/checkout/${expRef}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
        senderNumber: '01755667700',
        submittedTxId: 'BKEXPDELAY11',
      });
    expect(expSub.status).toBe(201);
    expect(expSub.body.invoice.status).toBe('AUTO_VERIFICATION_PENDING');

    db.prepare(`UPDATE invoices SET expires_at = ? WHERE id = ?`).run(
      new Date(Date.now() - 60_000).toISOString(),
      expId
    );

    const lateSms = {
      senderAddress: 'bKash',
      body: 'You have received Tk 350.00 from 01755667700. TrxID BKEXPDELAY11',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const lateSmsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: lateSms,
        })
      )
      .send(lateSms);
    expect(lateSmsRes.status).toBe(201);
    expect(lateSmsRes.body.paymentStatus).toBe('REJECTED');

    // 11c. Underpaid SMS arriving for AUTO_VERIFICATION_PENDING invoice escalates to MANUAL_VERIFICATION_PENDING + REVIEW_REQUIRED
    const underInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({ businessRef: 'ORD-UNDER-SMS-11', expectedAmountMinor: 50000 });
    expect(underInv.status).toBe(201);
    const underRef = underInv.body.invoice.invoice_ref as string;

    const underSub = await request(app)
      .post(`/api/v1/checkout/${underRef}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: accBkashId,
        senderNumber: '01799009900',
        submittedTxId: 'BKUNDER11',
      });
    expect(underSub.status).toBe(201);

    const underSms = {
      senderAddress: 'bKash',
      body: 'You have received Tk 300.00 from 01799009900. TrxID BKUNDER11',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const underSmsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: device1Id,
          secret: device1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: underSms,
        })
      )
      .send(underSms);
    expect(underSmsRes.status).toBe(201);
    expect(underSmsRes.body.paymentStatus).toBe('REVIEW_REQUIRED');

    const underStatus = await request(app).get(`/api/v1/checkout/${underRef}`);
    expect(underStatus.status).toBe(200);
    expect(underStatus.body.invoice.status).toBe('MANUAL_VERIFICATION_PENDING');
  });

  it('12. Receiving account edit, enable/disable toggle, and FK-safe delete work end-to-end', async () => {
    const createAccRes = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: bizId,
        providerCode: 'BKASH',
        accountNumber: '01700001234',
        accountHolderName: 'Temp Wallet',
        accountType: 'PERSONAL',
      });
    expect(createAccRes.status).toBe(201);
    const tempAccId = createAccRes.body.account.id as string;

    const editAccRes = await request(app)
      .patch(`/api/v1/admin/accounts/${tempAccId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        accountNumber: '01700005678',
        accountHolderName: 'Dhroon Store Wallet',
        accountType: 'MERCHANT',
      });
    expect(editAccRes.status).toBe(200);
    expect(editAccRes.body.account.account_number).toBe('01700005678');
    expect(editAccRes.body.account.account_holder_name).toBe('Dhroon Store Wallet');
    expect(editAccRes.body.account.account_type).toBe('MERCHANT');

    const invRes = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKey)
      .send({ businessRef: 'ORD-ACC-TOGGLE-12', expectedAmountMinor: 25000 });
    expect(invRes.status).toBe(201);
    const invRef = invRes.body.invoice.invoice_ref as string;

    // Disable account -> should disappear from checkout options
    const disableRes = await request(app)
      .patch(`/api/v1/admin/accounts/${tempAccId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.account.is_active).toBe(0);

    const checkoutDisabled = await request(app).get(`/api/v1/checkout/${invRef}`);
    expect(checkoutDisabled.status).toBe(200);
    const disabledOptions = checkoutDisabled.body.paymentOptions as Array<{
      providerCode: string;
      accounts: Array<{ id: string; accountNumber: string }>;
    }>;
    const disabledMatch = disabledOptions.some((o) => o.accounts.some((a) => a.id === tempAccId));
    expect(disabledMatch).toBe(false);

    // Re-enable account -> should appear again in checkout options
    const enableRes = await request(app)
      .patch(`/api/v1/admin/accounts/${tempAccId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: true });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.account.is_active).toBe(1);

    const checkoutEnabled = await request(app).get(`/api/v1/checkout/${invRef}`);
    expect(checkoutEnabled.status).toBe(200);
    const enabledOptions = checkoutEnabled.body.paymentOptions as Array<{
      providerCode: string;
      accounts: Array<{ id: string; accountNumber: string }>;
    }>;
    const enabledAccount = enabledOptions
      .flatMap((o) => o.accounts)
      .find((a) => a.id === tempAccId);
    expect(enabledAccount).toBeDefined();
    expect(enabledAccount?.accountNumber).toBe('01700005678');

    // Deleting an account that already has payment history must return 409 ACCOUNT_IN_USE
    const usedDeleteRes = await request(app)
      .delete(`/api/v1/admin/accounts/${accBkashId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(usedDeleteRes.status).toBe(409);
    expect(usedDeleteRes.body.error).toBe('ACCOUNT_IN_USE');

    // Deleting an unused account succeeds
    const cleanDeleteRes = await request(app)
      .delete(`/api/v1/admin/accounts/${tempAccId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(cleanDeleteRes.status).toBe(200);
    expect(cleanDeleteRes.body.ok).toBe(true);
    expect(cleanDeleteRes.body.deletedId).toBe(tempAccId);
  });

  it('13. Rotates 2 bKash Personal numbers across consecutive orders and auto-verifies via each linked Android phone', async () => {
    const rotBizRes = await request(app)
      .post('/api/v1/admin/businesses')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'ROTATE_2PHONE', name: 'Two Phone Shop' });
    expect(rotBizRes.status).toBe(201);
    const rotBizId = rotBizRes.body.business.id as string;

    const rotPhones: Array<{ id: string; secret: string }> = [];
    for (let i = 1; i <= 2; i++) {
      const pairRes = await request(app)
        .post('/api/v1/admin/devices/pairing-token')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ businessId: rotBizId, label: `RotPhone-${i}` });
      expect(pairRes.status).toBe(201);

      const enrollRes = await request(app).post('/api/v1/devices/enroll').send({
        pairingToken: pairRes.body.pairingToken,
        deviceUid: `ANDROID-ROT-00${i}`,
        deviceName: `Rotation Phone ${i}`,
        appVersion: '2.1.0',
      });
      expect(enrollRes.status).toBe(201);

      const approveRes = await request(app)
        .post(`/api/v1/admin/devices/${enrollRes.body.deviceId}/approve`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(approveRes.status).toBe(200);

      rotPhones.push({ id: enrollRes.body.deviceId, secret: enrollRes.body.hmacSecret });
    }

    const p1Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: rotBizId,
        providerCode: 'BKASH',
        accountNumber: '01711000111',
        accountHolderName: 'Personal Phone 1',
        accountType: 'PERSONAL',
        deviceId: rotPhones[0].id,
        simSlot: 0,
      });
    expect(p1Res.status).toBe(201);
    const p1Id = p1Res.body.account.id as string;

    const p2Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: rotBizId,
        providerCode: 'BKASH',
        accountNumber: '01822000222',
        accountHolderName: 'Personal Phone 2',
        accountType: 'PERSONAL',
        deviceId: rotPhones[1].id,
        simSlot: 0,
      });
    expect(p2Res.status).toBe(201);
    const p2Id = p2Res.body.account.id as string;

    const createInv = async (ref: string, amountMinor: number) => {
      const res = await request(app)
        .post('/api/v1/admin/invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          businessId: rotBizId,
          businessRef: ref,
          expectedAmountMinor: amountMinor,
          paymentChannel: 'MFS_TRANSFER',
        });
      expect(res.status).toBe(201);
      return res.body.invoice.invoice_ref as string;
    };

    const getPrimaryBkashPersonalId = async (invRef: string) => {
      const res = await request(app).get(`/api/v1/checkout/${invRef}`);
      expect(res.status).toBe(200);
      const bkashOpt = (
        res.body.paymentOptions as Array<{
          providerCode: string;
          accounts: Array<{ id: string; accountType: string }>;
        }>
      ).find((o) => o.providerCode === 'BKASH');
      expect(bkashOpt).toBeDefined();
      const personalAccounts = bkashOpt!.accounts.filter((a) => a.accountType === 'PERSONAL');
      expect(personalAccounts.length).toBe(2);
      return personalAccounts[0].id;
    };

    const inv1 = await createInv('ORD-ROT-1', 50000);
    const inv2 = await createInv('ORD-ROT-2', 60000);
    const inv3 = await createInv('ORD-ROT-3', 70000);

    // Order 1 -> Phone 1, Order 2 -> Phone 2, Order 3 -> Phone 1, and Order 2 stays sticky on refresh
    expect(await getPrimaryBkashPersonalId(inv1)).toBe(p1Id);
    expect(await getPrimaryBkashPersonalId(inv2)).toBe(p2Id);
    expect(await getPrimaryBkashPersonalId(inv3)).toBe(p1Id);
    expect(await getPrimaryBkashPersonalId(inv2)).toBe(p2Id);

    // Pay Order 2 (routed to Phone 2) and verify Phone 2's SMS settles it automatically
    const sub2 = await request(app)
      .post(`/api/v1/checkout/${inv2}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: p2Id,
        senderNumber: '01755000902',
        submittedTxId: 'BKROTPHONE2',
      });
    expect(sub2.status).toBe(201);
    expect(sub2.body.invoice.status).toBe('AUTO_VERIFICATION_PENDING');

    const sms2 = {
      clientEventId: 'evt-rot-phone2',
      senderAddress: 'bKash',
      body: 'You have received Tk 600.00 from 01755000902. Fee Tk 0.00. TrxID BKROTPHONE2',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const sms2Res = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: rotPhones[1].id,
          secret: rotPhones[1].secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: sms2,
        })
      )
      .send(sms2);
    expect(sms2Res.status).toBe(201);
    expect(sms2Res.body.paymentStatus).toBe('SUCCESSFUL');

    const chk2After = await request(app).get(`/api/v1/checkout/${inv2}`);
    expect(chk2After.status).toBe(200);
    expect(chk2After.body.invoice.status).toBe('PAID');

    // Pay Order 3 (routed to Phone 1) and verify Phone 1's SMS settles it automatically
    const sub3 = await request(app)
      .post(`/api/v1/checkout/${inv3}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: p1Id,
        senderNumber: '01755000903',
        submittedTxId: 'BKROTPHONE1',
      });
    expect(sub3.status).toBe(201);

    const sms1 = {
      clientEventId: 'evt-rot-phone1',
      senderAddress: 'bKash',
      body: 'You have received Tk 700.00 from 01755000903. Fee Tk 0.00. TrxID BKROTPHONE1',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const sms1Res = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: rotPhones[0].id,
          secret: rotPhones[0].secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: sms1,
        })
      )
      .send(sms1);
    expect(sms1Res.status).toBe(201);
    expect(sms1Res.body.paymentStatus).toBe('SUCCESSFUL');

    const chk3After = await request(app).get(`/api/v1/checkout/${inv3}`);
    expect(chk3After.status).toBe(200);
    expect(chk3After.body.invoice.status).toBe('PAID');
  });

  it('14. Checkout dynamically shows only the receiving number whose linked Android phone is Online', async () => {
    const bizRes = await request(app)
      .post('/api/v1/admin/businesses')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'ONLINE_ONLY_SHOP', name: 'Online Switch Shop' });
    expect(bizRes.status).toBe(201);
    const shopId = bizRes.body.business.id as string;

    const phones: Array<{ id: string; secret: string }> = [];
    for (let i = 1; i <= 2; i++) {
      const pairRes = await request(app)
        .post('/api/v1/admin/devices/pairing-token')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ businessId: shopId, label: `LivePhone-${i}` });
      expect(pairRes.status).toBe(201);

      const enrollRes = await request(app).post('/api/v1/devices/enroll').send({
        pairingToken: pairRes.body.pairingToken,
        deviceUid: `ANDROID-ONLINE-00${i}`,
        deviceName: `Live Phone ${i}`,
        appVersion: '2.1.0',
      });
      expect(enrollRes.status).toBe(201);

      const approveRes = await request(app)
        .post(`/api/v1/admin/devices/${enrollRes.body.deviceId}/approve`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(approveRes.status).toBe(200);

      phones.push({ id: enrollRes.body.deviceId, secret: enrollRes.body.hmacSecret });
    }

    const acc1Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: shopId,
        providerCode: 'BKASH',
        accountNumber: '01733000111',
        accountHolderName: 'Online Phone 1',
        accountType: 'PERSONAL',
        deviceId: phones[0].id,
      });
    expect(acc1Res.status).toBe(201);
    const acc1Id = acc1Res.body.account.id as string;

    const acc2Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: shopId,
        providerCode: 'BKASH',
        accountNumber: '01844000222',
        accountHolderName: 'Online Phone 2',
        accountType: 'PERSONAL',
        deviceId: phones[1].id,
      });
    expect(acc2Res.status).toBe(201);
    const acc2Id = acc2Res.body.account.id as string;

    const invRes = await request(app)
      .post('/api/v1/admin/invoices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: shopId,
        businessRef: 'ORD-ONLINE-1',
        expectedAmountMinor: 45000,
        paymentChannel: 'MFS_TRANSFER',
      });
    expect(invRes.status).toBe(201);
    const invRef = invRes.body.invoice.invoice_ref as string;

    const getVisibleBkashAccountIds = async (ref: string) => {
      const res = await request(app).get(`/api/v1/checkout/${ref}`);
      expect(res.status).toBe(200);
      const bkashOpt = (
        res.body.paymentOptions as Array<{
          providerCode: string;
          accounts: Array<{ id: string }>;
        }>
      ).find((o) => o.providerCode === 'BKASH');
      return bkashOpt ? bkashOpt.accounts.map((a) => a.id) : [];
    };

    // Both phones online -> both numbers available
    expect(await getVisibleBkashAccountIds(invRef)).toEqual([acc1Id, acc2Id]);

    // Phone 1 goes offline, Phone 2 stays online -> ONLY Phone 2's number is shown
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    db.prepare(
      `UPDATE android_devices
       SET last_heartbeat_at = ?, last_successful_sync_at = NULL, approved_at = ?, created_at = ?
       WHERE id = ?`
    ).run(tenMinAgo, tenMinAgo, tenMinAgo, phones[0].id);

    expect(await getVisibleBkashAccountIds(invRef)).toEqual([acc2Id]);

    // Phone 1 sends heartbeat (comes back online) and Phone 2 goes offline -> ONLY Phone 1's number is shown
    const hbBody = { batteryPct: 88, networkType: '4G', pendingEventCount: 0 };
    const hbRes = await request(app)
      .post('/api/v1/devices/heartbeat')
      .set(
        signDeviceHeaders({
          deviceId: phones[0].id,
          secret: phones[0].secret,
          method: 'POST',
          path: '/api/v1/devices/heartbeat',
          body: hbBody,
        })
      )
      .send(hbBody);
    expect(hbRes.status).toBe(200);

    db.prepare(
      `UPDATE android_devices
       SET last_heartbeat_at = ?, last_successful_sync_at = NULL, approved_at = ?, created_at = ?
       WHERE id = ?`
    ).run(tenMinAgo, tenMinAgo, tenMinAgo, phones[1].id);

    expect(await getVisibleBkashAccountIds(invRef)).toEqual([acc1Id]);

    // Both phones offline -> neither offline number is exposed at checkout
    db.prepare(
      `UPDATE android_devices
       SET last_heartbeat_at = ?, last_successful_sync_at = NULL, approved_at = ?, created_at = ?
       WHERE id = ?`
    ).run(tenMinAgo, tenMinAgo, tenMinAgo, phones[0].id);

    expect(await getVisibleBkashAccountIds(invRef)).toEqual([]);
  });

  it('15. Admin can delete any paired phone at any time even with linked accounts and synced SMS history while preserving transactions', async () => {
    const bizRes = await request(app)
      .post('/api/v1/admin/businesses')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'DEL_PHONE_SHOP', name: 'Delete Phone Shop' });
    expect(bizRes.status).toBe(201);
    const shopId = bizRes.body.business.id as string;

    const pairRes = await request(app)
      .post('/api/v1/admin/devices/pairing-token')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ businessId: shopId, label: 'Temp Phone' });
    expect(pairRes.status).toBe(201);

    const enrollRes = await request(app).post('/api/v1/devices/enroll').send({
      pairingToken: pairRes.body.pairingToken,
      deviceUid: 'ANDROID-DEL-001',
      deviceName: 'Disposable Phone',
      appVersion: '2.1.0',
    });
    expect(enrollRes.status).toBe(201);
    const delDeviceId = enrollRes.body.deviceId as string;
    const delSecret = enrollRes.body.hmacSecret as string;

    const approveRes = await request(app)
      .post(`/api/v1/admin/devices/${delDeviceId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(approveRes.status).toBe(200);

    const accRes = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: shopId,
        providerCode: 'BKASH',
        accountNumber: '01777000888',
        accountHolderName: 'Shop Wallet',
        accountType: 'PERSONAL',
        deviceId: delDeviceId,
      });
    expect(accRes.status).toBe(201);
    const accId = accRes.body.account.id as string;

    const smsBody = {
      clientEventId: 'evt-before-delete',
      senderAddress: 'bKash',
      body: 'You have received Tk 250.00 from 01711112222. Fee Tk 0.00. TrxID BKDELPHONE1',
      receivedAt: new Date().toISOString(),
    };
    const smsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: delDeviceId,
          secret: delSecret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsBody,
        })
      )
      .send(smsBody);
    expect(smsRes.status).toBe(201);
    const txId = smsRes.body.transactionId as string;

    // Delete phone even though it has used pairing token, linked receiving account, and synced SMS + transaction
    const delRes = await request(app)
      .delete(`/api/v1/admin/devices/${delDeviceId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.ok).toBe(true);
    expect(delRes.body.deletedId).toBe(delDeviceId);

    // Device is gone from /devices, receiving account is unlinked cleanly, and transaction still exists
    const listDevRes = await request(app)
      .get(`/api/v1/admin/devices?businessId=${shopId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listDevRes.status).toBe(200);
    expect((listDevRes.body.devices as Array<{ id: string }>).some((d) => d.id === delDeviceId)).toBe(false);

    const accRow = db.prepare('SELECT device_id FROM receiving_accounts WHERE id = ?').get(accId) as {
      device_id: string | null;
    };
    expect(accRow.device_id).toBeNull();

    const txRes = await request(app)
      .get(`/api/v1/admin/transactions?businessId=${shopId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(txRes.status).toBe(200);
    expect((txRes.body.transactions as Array<{ id: string }>).some((t) => t.id === txId)).toBe(true);
  });

  it('16. Enforces strict single-use Transaction ID across auto-verified, pending, manually confirmed, and cross-phone flows', async () => {
    const bizRes = await request(app)
      .post('/api/v1/admin/businesses')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'SINGLE_TXID_SHOP', name: 'Single Use TxID Shop' });
    expect(bizRes.status).toBe(201);
    const shopId = bizRes.body.business.id as string;

    const phones: Array<{ id: string; secret: string }> = [];
    for (let i = 1; i <= 2; i++) {
      const pairRes = await request(app)
        .post('/api/v1/admin/devices/pairing-token')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ businessId: shopId, label: `TxLockPhone-${i}` });
      expect(pairRes.status).toBe(201);

      const enrollRes = await request(app).post('/api/v1/devices/enroll').send({
        pairingToken: pairRes.body.pairingToken,
        deviceUid: `ANDROID-TXLOCK-00${i}`,
        deviceName: `TxLock Phone ${i}`,
        appVersion: '2.1.0',
      });
      expect(enrollRes.status).toBe(201);

      const approveRes = await request(app)
        .post(`/api/v1/admin/devices/${enrollRes.body.deviceId}/approve`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(approveRes.status).toBe(200);

      phones.push({ id: enrollRes.body.deviceId, secret: enrollRes.body.hmacSecret });
    }

    const acc1Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: shopId,
        providerCode: 'BKASH',
        accountNumber: '01788000111',
        accountHolderName: 'Wallet 1',
        accountType: 'PERSONAL',
        deviceId: phones[0].id,
      });
    expect(acc1Res.status).toBe(201);
    const acc1Id = acc1Res.body.account.id as string;

    const acc2Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: shopId,
        providerCode: 'BKASH',
        accountNumber: '01888000222',
        accountHolderName: 'Wallet 2',
        accountType: 'PERSONAL',
        deviceId: phones[1].id,
      });
    expect(acc2Res.status).toBe(201);

    const makeInvoice = async (ref: string, amountMinor = 40000) => {
      const res = await request(app)
        .post('/api/v1/admin/invoices')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          businessId: shopId,
          businessRef: ref,
          expectedAmountMinor: amountMinor,
          paymentChannel: 'MFS_TRANSFER',
        });
      expect(res.status).toBe(201);
      return { id: res.body.invoice.id as string, ref: res.body.invoice.invoice_ref as string };
    };

    // 16a. Auto-settled invoice TxID cannot be reused on a 2nd invoice (even with lowercase/whitespace)
    const invA1 = await makeInvoice('ORD-TX16-A1');
    const invA2 = await makeInvoice('ORD-TX16-A2');

    const smsA = {
      clientEventId: 'evt-single-tx-a',
      senderAddress: 'bKash',
      body: 'You have received Tk 400.00 from 01710001111. Fee Tk 0.00. TrxID BKUSED123',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const smsARes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: phones[0].id,
          secret: phones[0].secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsA,
        })
      )
      .send(smsA);
    expect(smsARes.status).toBe(201);

    const payA1 = await request(app)
      .post(`/api/v1/checkout/${invA1.ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc1Id,
        senderNumber: '01710001111',
        submittedTxId: 'BKUSED123',
      });
    expect(payA1.status).toBe(201);
    expect(payA1.body.invoice.status).toBe('PAID');

    // Attempt reuse with spaces/lowercase on invA2 -> REJECTED_REPLAY_TXID + security alert
    const reuseA2 = await request(app)
      .post(`/api/v1/checkout/${invA2.ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc1Id,
        senderNumber: '01710001111',
        submittedTxId: ' bkused123 ',
      });
    expect(reuseA2.status).toBe(201);
    expect(reuseA2.body.verificationOutcome).toBe('REJECTED_REPLAY_TXID');
    expect(reuseA2.body.invoice.status).toBe('UNPAID');

    const replayAlert = db
      .prepare(
        `SELECT alert_type FROM security_alerts
         WHERE business_id = ? AND alert_type = 'TXID_REPLAY_ATTEMPT'
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(shopId) as { alert_type: string } | undefined;
    expect(replayAlert?.alert_type).toBe('TXID_REPLAY_ATTEMPT');

    // Sending the exact same TxID SMS from Phone 2 in the same business is flagged DUPLICATE
    const smsDuplicatePhone2 = {
      clientEventId: 'evt-single-tx-phone2-dup',
      senderAddress: 'bKash',
      body: 'You have received Tk 400.00 from 01710001111. Fee Tk 0.00. TrxID BKUSED123',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const dupSmsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: phones[1].id,
          secret: phones[1].secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsDuplicatePhone2,
        })
      )
      .send(smsDuplicatePhone2);
    expect(dupSmsRes.status).toBe(200);
    expect(dupSmsRes.body.paymentStatus).toBe('DUPLICATE');

    // 16b. Manually confirmed invoice (no SMS transaction row) locks that TxID against reuse
    const invM1 = await makeInvoice('ORD-TX16-M1', 55000);
    const invM2 = await makeInvoice('ORD-TX16-M2', 55000);

    const subM1 = await request(app)
      .post(`/api/v1/checkout/${invM1.ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc1Id,
        senderNumber: '01722223333',
        submittedTxId: 'BKMANLOCK1',
      });
    expect(subM1.status).toBe(201);
    expect(subM1.body.invoice.status).toBe('AUTO_VERIFICATION_PENDING');

    const attemptM1 = db
      .prepare('SELECT id FROM payment_attempts WHERE invoice_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(invM1.id) as { id: string };

    const confirmM1 = await request(app)
      .post(`/api/v1/admin/verifications/${attemptM1.id}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        reason: 'Verified manually in bKash app',
      });
    expect(confirmM1.status).toBe(200);
    expect(confirmM1.body.invoice.status).toBe('PAID');

    const reuseM2 = await request(app)
      .post(`/api/v1/checkout/${invM2.ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc1Id,
        senderNumber: '01722223333',
        submittedTxId: 'BKMANLOCK1',
      });
    expect(reuseM2.status).toBe(201);
    expect(reuseM2.body.verificationOutcome).toBe('REJECTED_REPLAY_TXID');
    expect(reuseM2.body.invoice.status).toBe('UNPAID');

    // 16c. Pending TxID on Invoice P1 blocks Invoice P2, and manual CONFIRM cannot reuse an already-paid TxID
    const invP1 = await makeInvoice('ORD-TX16-P1', 30000);
    const invP2 = await makeInvoice('ORD-TX16-P2', 30000);

    const subP1 = await request(app)
      .post(`/api/v1/checkout/${invP1.ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc1Id,
        senderNumber: '01733334444',
        submittedTxId: 'BKPENDING16',
      });
    expect(subP1.status).toBe(201);
    expect(subP1.body.invoice.status).toBe('AUTO_VERIFICATION_PENDING');

    const subP2 = await request(app)
      .post(`/api/v1/checkout/${invP2.ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc1Id,
        senderNumber: '01733334444',
        submittedTxId: 'BKPENDING16',
      });
    expect(subP2.status).toBe(201);
    expect(subP2.body.verificationOutcome).toBe('REJECTED_REPLAY_TXID');
    expect(subP2.body.invoice.status).toBe('UNPAID');

    // Even if a pending attempt existed before settlement with the same TxID, admin CONFIRM is blocked
    const subP2Fresh = await request(app)
      .post(`/api/v1/checkout/${invP2.ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc1Id,
        senderNumber: '01733334444',
        submittedTxId: 'BKRACE16',
      });
    expect(subP2Fresh.status).toBe(201);
    const attemptP2 = db
      .prepare('SELECT id FROM payment_attempts WHERE invoice_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(invP2.id) as { id: string };

    // Settle invM2 separately with BKRACE16 by confirming another attempt, or simulate paid attempt with BKRACE16
    const invP3 = await makeInvoice('ORD-TX16-P3', 30000);
    db.prepare(
      `INSERT INTO payment_attempts (
        id, invoice_id, business_id, provider_id, receiving_account_id, sender_number,
        submitted_tx_id, submitted_amount_minor, currency, attempt_mode, status, payment_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'BDT', 'AUTO', 'PAID', 'SUCCESSFUL')`
    ).run(
      'att_race_winner_16',
      invP3.id,
      shopId,
      (db.prepare('SELECT id FROM payment_providers WHERE code = ?').get('BKASH') as { id: string }).id,
      acc1Id,
      '01733334444',
      'BKRACE16',
      30000
    );

    const blockedManualConfirm = await request(app)
      .post(`/api/v1/admin/verifications/${attemptP2.id}/confirm`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        reason: 'Attempt to confirm duplicate TxID manually',
      });
    expect(blockedManualConfirm.status).toBe(400);
    expect(blockedManualConfirm.body.error).toBe('CONFIRM_FAILED');
  });

  it('17. Dynamic failover for provider-only invoices, offline fallback protection, cross-tenant account validation, and superseded TxID recovery', async () => {
    const bizRes = await request(app)
      .post('/api/v1/admin/businesses')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'BUGFIX_REGR_SHOP', name: 'Regression Shop' });
    expect(bizRes.status).toBe(201);
    const shopId = bizRes.body.business.id as string;

    const intRes = await request(app)
      .post('/api/v1/admin/integrations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ businessId: shopId, name: 'Regression Storefront' });
    expect(intRes.status).toBe(201);
    const shopApiKey = intRes.body.apiKey as string;

    const phones: Array<{ id: string; secret: string }> = [];
    for (let i = 1; i <= 2; i++) {
      const pairRes = await request(app)
        .post('/api/v1/admin/devices/pairing-token')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ businessId: shopId, label: `RegrPhone-${i}` });
      const enrollRes = await request(app).post('/api/v1/devices/enroll').send({
        pairingToken: pairRes.body.pairingToken,
        deviceUid: `ANDROID-REGR-00${i}`,
        deviceName: `Regression Phone ${i}`,
        appVersion: '2.1.0',
      });
      await request(app)
        .post(`/api/v1/admin/devices/${enrollRes.body.deviceId}/approve`)
        .set('Authorization', `Bearer ${adminToken}`);
      phones.push({ id: enrollRes.body.deviceId, secret: enrollRes.body.hmacSecret });
    }

    const acc1Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: shopId,
        providerCode: 'BKASH',
        accountNumber: '01751000001',
        accountHolderName: 'Phone 1 Personal',
        accountType: 'PERSONAL',
        deviceId: phones[0].id,
      });
    const acc1Id = acc1Res.body.account.id as string;

    const acc2Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        businessId: shopId,
        providerCode: 'BKASH',
        accountNumber: '01751000002',
        accountHolderName: 'Phone 2 Personal',
        accountType: 'PERSONAL',
        deviceId: phones[1].id,
      });
    const acc2Id = acc2Res.body.account.id as string;

    // 17a. Provider-only invoice must NOT lock receiving_account_id; taking Phone 1 offline dynamically hides Phone 1
    const provInvRes = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', shopApiKey)
      .send({
        businessRef: 'ORD-REGR-FAILOVER',
        expectedAmountMinor: 50000,
        providerCode: 'BKASH',
      });
    expect(provInvRes.status).toBe(201);
    expect(provInvRes.body.invoice.receiving_account_id).toBeNull();
    const provRef = provInvRes.body.invoice.invoice_ref as string;

    // Mark Phone 1 offline after invoice creation
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    db.prepare(
      `UPDATE android_devices
       SET last_heartbeat_at = ?, last_successful_sync_at = NULL, approved_at = ?, created_at = ?
       WHERE id = ?`
    ).run(tenMinAgo, tenMinAgo, tenMinAgo, phones[0].id);

    const chkGet = await request(app).get(`/api/v1/checkout/${provRef}`);
    expect(chkGet.status).toBe(200);
    const bkashOpt = (chkGet.body.paymentOptions as Array<{ providerCode: string; accounts: Array<{ id: string }> }>).find(
      (o) => o.providerCode === 'BKASH'
    );
    expect(bkashOpt?.accounts.map((a) => a.id)).toEqual([acc2Id]);

    // 17b. Submitting checkout WITHOUT receivingAccountId selects online Phone 2 (not offline Phone 1)
    const fallbackSubmit = await request(app)
      .post(`/api/v1/checkout/${provRef}/submit`)
      .send({
        providerCode: 'BKASH',
        senderNumber: '01799001122',
        submittedTxId: 'BKFALLBACK2',
      });
    expect(fallbackSubmit.status).toBe(201);
    const createdAttempt = db
      .prepare('SELECT receiving_account_id FROM payment_attempts WHERE invoice_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(provInvRes.body.invoice.id) as { receiving_account_id: string };
    expect(createdAttempt.receiving_account_id).toBe(acc2Id);

    // 17c. External API rejects cross-tenant receivingAccountId and non-numeric MFS senderNumber
    const crossTenantAttempt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${provRef}/attempts`)
      .set('X-Api-Key', shopApiKey)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: accBkashId, // belongs to a different business!
        senderNumber: '01799001122',
        submittedTxId: 'BKCROSS99',
      });
    expect(crossTenantAttempt.status).toBe(400);

    const badSenderAttempt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${provRef}/attempts`)
      .set('X-Api-Key', shopApiKey)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc2Id,
        senderNumber: 'abcdef',
        submittedTxId: 'BKBADSEND1',
      });
    expect(badSenderAttempt.status).toBe(400);

    // 17d. Superseded/typo TxID on an invoice later paid with another TxID does NOT block reusing that TxID elsewhere
    const typoInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', shopApiKey)
      .send({ businessRef: 'ORD-TYPO-1', expectedAmountMinor: 30000, providerCode: 'BKASH' });
    const typoRef = typoInv.body.invoice.invoice_ref as string;

    // Customer submits 'BKREAL777' by mistake on typoInv, then corrects to 'BKCORRECT88' which gets paid
    const firstTypo = await request(app)
      .post(`/api/v1/checkout/${typoRef}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc2Id,
        senderNumber: '01712121212',
        submittedTxId: 'BKREAL777',
      });
    expect(firstTypo.status).toBe(201);

    const smsCorrect = {
      senderAddress: 'bKash',
      body: 'You have received Tk 300.00 from 01712121212. TrxID BKCORRECT88',
      receivedAt: new Date().toISOString(),
    };
    await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: phones[1].id,
          secret: phones[1].secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsCorrect,
        })
      )
      .send(smsCorrect);

    const fixAttempt = await request(app)
      .post(`/api/v1/checkout/${typoRef}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc2Id,
        senderNumber: '01712121212',
        submittedTxId: 'BKCORRECT88',
      });
    expect(fixAttempt.body.verificationOutcome).toBe('AUTO_PAID');
    expect(fixAttempt.body.invoice.status).toBe('PAID');

    // Now the actual customer for ORD-TYPO-2 submits 'BKREAL777' -> allowed (not falsely blocked as replay)!
    const secondInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', shopApiKey)
      .send({ businessRef: 'ORD-TYPO-2', expectedAmountMinor: 30000, providerCode: 'BKASH' });
    const reuseTypoRes = await request(app)
      .post(`/api/v1/checkout/${secondInv.body.invoice.invoice_ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc2Id,
        senderNumber: '01712121212',
        submittedTxId: 'BKREAL777',
      });
    expect(reuseTypoRes.body.verificationOutcome).toBe('AUTO_PENDING_SMS');

    // 17e. Expired invoice with stale pending attempt must NOT hijack delayed SMS matching for a newer active invoice
    const expStaleInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', shopApiKey)
      .send({ businessRef: 'ORD-EXPHIJACK-1', expectedAmountMinor: 45000, providerCode: 'BKASH' });
    await request(app)
      .post(`/api/v1/checkout/${expStaleInv.body.invoice.invoice_ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc2Id,
        senderNumber: '01755009988',
        submittedTxId: 'BKEXPFRESH1',
      });
    db.prepare(`UPDATE invoices SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`).run(
      expStaleInv.body.invoice.id
    );
    await request(app).get(`/api/v1/checkout/${expStaleInv.body.invoice.invoice_ref}`);

    const freshActiveInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', shopApiKey)
      .send({ businessRef: 'ORD-EXPHIJACK-2', expectedAmountMinor: 45000, providerCode: 'BKASH' });
    await request(app)
      .post(`/api/v1/checkout/${freshActiveInv.body.invoice.invoice_ref}/submit`)
      .send({
        providerCode: 'BKASH',
        receivingAccountId: acc2Id,
        senderNumber: '01755009988',
        submittedTxId: 'BKEXPFRESH1',
      });

    const freshSmsBody = {
      senderAddress: 'bKash',
      body: 'You have received Tk 450.00 from 01755009988. TrxID BKEXPFRESH1',
      receivedAt: new Date().toISOString(),
    };
    const freshSmsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: phones[1].id,
          secret: phones[1].secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: freshSmsBody,
        })
      )
      .send(freshSmsBody);
    expect(freshSmsRes.status).toBe(201);
    expect(freshSmsRes.body.autoSettledInvoiceId).toBe(freshActiveInv.body.invoice.id);
    expect(acc1Id).toBeTruthy();
  });
});
