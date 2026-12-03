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
  });
});
