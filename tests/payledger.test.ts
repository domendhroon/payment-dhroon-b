import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { createDatabase, setDbForTesting } from '../server/db/database.js';
import {
  signWebhookPayload,
  verifyWebhookSignature,
} from '../server/services/webhookService.js';
import {
  buildDeviceCanonicalString,
  computeHmacSha256,
  generateRandomToken,
  validateWebhookUrl,
} from '../server/utils/crypto.js';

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

describe('Dhroon PayLedger Complete Backend & Security Suite', () => {
  let app: ReturnType<typeof createApp>;
  let superAdminToken: string;
  let bizAId: string;
  let bizBId: string;
  let bizAAdminToken: string;
  let extKeyA: string;
  let extKeyB: string;
  let accBkashAId: string;
  let accNagadAId: string;
  let deviceA1Id: string;
  let deviceA1Secret: string;
  let deviceA2Id: string;
  let deviceA2Secret: string;

  beforeAll(async () => {
    const db = createDatabase(':memory:');
    setDbForTesting(db);
    app = createApp();

    // 1. Bootstrap Super Admin
    const bootRes = await request(app).post('/api/v1/auth/bootstrap').send({
      email: 'owner@payledger.test',
      fullName: 'Platform Owner',
      password: 'StrongPassword#2026',
    });
    expect(bootRes.status).toBe(201);
    superAdminToken = bootRes.body.token;

    // 2. Second bootstrap attempt must lock out
    const bootSecond = await request(app).post('/api/v1/auth/bootstrap').send({
      email: 'attacker@payledger.test',
      fullName: 'Attacker',
      password: 'StrongPassword#2026',
    });
    expect(bootSecond.status).toBe(409);

    // 3. Create two isolated Businesses (Tenant A & Tenant B)
    const bizARes = await request(app)
      .post('/api/v1/admin/businesses')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ code: 'ALPHA_STORE', name: 'Alpha Store BD' });
    expect(bizARes.status).toBe(201);
    bizAId = bizARes.body.business.id;

    const bizBRes = await request(app)
      .post('/api/v1/admin/businesses')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ code: 'BETA_MART', name: 'Beta Mart BD' });
    expect(bizBRes.status).toBe(201);
    bizBId = bizBRes.body.business.id;

    // 4. Create Tenant A Business Admin user
    const userARes = await request(app)
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        email: 'admin.a@alpha.test',
        fullName: 'Alpha Admin',
        password: 'AlphaPassword#2026',
        roleName: 'BUSINESS_ADMIN',
        businessId: bizAId,
      });
    expect(userARes.status).toBe(201);

    const loginARes = await request(app).post('/api/v1/auth/login').send({
      email: 'admin.a@alpha.test',
      password: 'AlphaPassword#2026',
    });
    expect(loginARes.status).toBe(200);
    bizAAdminToken = loginARes.body.token;

    // 5. Enroll & approve 2 Android devices for Business A
    const pair1 = await request(app)
      .post('/api/v1/admin/devices/pairing-token')
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({ businessId: bizAId, label: 'Pixel 7 Gateway 1' });
    expect(pair1.status).toBe(201);

    const enroll1 = await request(app).post('/api/v1/devices/enroll').send({
      pairingToken: pair1.body.pairingToken,
      deviceUid: 'AND-UID-001',
      deviceName: 'Gateway Phone 1',
      appVersion: '1.2.0',
    });
    expect(enroll1.status).toBe(201);
    deviceA1Id = enroll1.body.deviceId;
    deviceA1Secret = enroll1.body.hmacSecret;

    // Pending device cannot send SMS yet
    const preApproveHeaders = signDeviceHeaders({
      deviceId: deviceA1Id,
      secret: deviceA1Secret,
      method: 'POST',
      path: '/api/v1/devices/heartbeat',
      body: { batteryPct: 88 },
    });
    const preApproveRes = await request(app)
      .post('/api/v1/devices/heartbeat')
      .set(preApproveHeaders)
      .send({ batteryPct: 88 });
    expect(preApproveRes.status).toBe(403);
    expect(preApproveRes.body.error).toBe('DEVICE_PENDING_APPROVAL');

    const approve1 = await request(app)
      .post(`/api/v1/admin/devices/${deviceA1Id}/approve`)
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({});
    expect(approve1.status).toBe(200);

    // Enroll & approve 2nd Android device for Business A (to test multi-device duplicate SMS)
    const pair2 = await request(app)
      .post('/api/v1/admin/devices/pairing-token')
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({ businessId: bizAId, label: 'Samsung A54 Gateway 2' });
    const enroll2 = await request(app).post('/api/v1/devices/enroll').send({
      pairingToken: pair2.body.pairingToken,
      deviceUid: 'AND-UID-002',
      deviceName: 'Gateway Phone 2',
    });
    deviceA2Id = enroll2.body.deviceId;
    deviceA2Secret = enroll2.body.hmacSecret;
    await request(app)
      .post(`/api/v1/admin/devices/${deviceA2Id}/approve`)
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({});

    // 6. Configure Receiving Accounts (bKash & Nagad) for Business A
    const acc1Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({
        businessId: bizAId,
        providerCode: 'BKASH',
        deviceId: deviceA1Id,
        accountNumber: '01711000001',
        accountHolderName: 'Alpha Store bKash',
        accountType: 'MERCHANT',
        simSlot: 0,
      });
    expect(acc1Res.status).toBe(201);
    accBkashAId = acc1Res.body.account.id;

    const acc2Res = await request(app)
      .post('/api/v1/admin/accounts')
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({
        businessId: bizAId,
        providerCode: 'NAGAD',
        deviceId: deviceA1Id,
        accountNumber: '01811000002',
        accountHolderName: 'Alpha Store Nagad',
        accountType: 'PERSONAL',
        simSlot: 1,
      });
    expect(acc2Res.status).toBe(201);
    accNagadAId = acc2Res.body.account.id;

    // 7. Create External Integrations for Business A and Business B
    const intARes = await request(app)
      .post('/api/v1/admin/integrations')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        businessId: bizAId,
        name: 'Dhroon Storefront A',
        webhookUrl: 'https://webhooks.alphastore.example/payledger',
      });
    expect(intARes.status).toBe(201);
    extKeyA = intARes.body.apiKey;

    const intBRes = await request(app)
      .post('/api/v1/admin/integrations')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        businessId: bizBId,
        name: 'Beta Storefront B',
      });
    expect(intBRes.status).toBe(201);
    extKeyB = intBRes.body.apiKey;
  });

  it('enforces unauthorized access and RBAC boundaries', async () => {
    const noAuth = await request(app).get('/api/v1/admin/invoices');
    expect(noAuth.status).toBe(401);

    const badExt = await request(app)
      .get('/api/v1/integrations/ext/invoices/INV-NONE')
      .set('X-Api-Key', 'pl_live_invalid_key');
    expect(badExt.status).toBe(401);
  });

  it('enforces strict multi-tenant data isolation across businesses', async () => {
    const invA = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({
        businessRef: 'ORD-A-100',
        expectedAmountMinor: 50000,
        providerCode: 'BKASH',
      });
    expect(invA.status).toBe(201);

    // Tenant B API key cannot view Tenant A's invoice
    const crossExt = await request(app)
      .get(`/api/v1/integrations/ext/invoices/${invA.body.invoice.invoice_ref}`)
      .set('X-Api-Key', extKeyB);
    expect(crossExt.status).toBe(404);

    // Tenant A Business Admin cannot query Tenant B's invoices or create accounts in Tenant B
    const crossAdmin = await request(app)
      .get(`/api/v1/admin/invoices?businessId=${bizBId}`)
      .set('Authorization', `Bearer ${bizAAdminToken}`);
    expect(crossAdmin.status).toBe(403);
    expect(crossAdmin.body.error).toBe('TENANT_FORBIDDEN');
  });

  it('supports idempotent invoice creation', async () => {
    const first = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .set('Idempotency-Key', 'idem-order-901')
      .send({
        businessRef: 'ORD-901',
        expectedAmountMinor: 125000,
        providerCode: 'BKASH',
      });
    expect(first.status).toBe(201);
    expect(first.body.idempotentReplay).toBe(false);

    const replay = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .set('Idempotency-Key', 'idem-order-901')
      .send({
        businessRef: 'ORD-901',
        expectedAmountMinor: 125000,
        providerCode: 'BKASH',
      });
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.invoice.id).toBe(first.body.invoice.id);
  });

  it('verifies automatic payment ONLY when sender, TxID, and full amount match', async () => {
    // 1. Create Invoice for 1500.00 BDT (150000 minor)
    const invRes = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({
        businessRef: 'ORD-AUTO-1',
        expectedAmountMinor: 150000,
        providerCode: 'BKASH',
        receivingAccountId: accBkashAId,
      });
    expect(invRes.status).toBe(201);
    const invoiceRef = invRes.body.invoice.invoice_ref;

    // 2. Android device sends bKash SMS
    const smsBody = {
      senderAddress: 'bKash',
      body: 'You have received Tk 1,500.00 from 01755667788. Fee Tk 0.00. Balance Tk 10,000.00. TrxID BK998877AA at 01/12/2026 10:15',
      receivedAt: new Date().toISOString(),
      simSlot: 0,
    };
    const smsHeaders = signDeviceHeaders({
      deviceId: deviceA1Id,
      secret: deviceA1Secret,
      method: 'POST',
      path: '/api/v1/sms/events',
      body: smsBody,
    });
    const smsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(smsHeaders)
      .send(smsBody);
    expect(smsRes.status).toBe(201);
    expect(smsRes.body.status).toBe('PARSED');

    // 3. Wrong TxID does NOT mark PAID
    const wrongTx = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${invoiceRef}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({
        providerCode: 'BKASH',
        senderNumber: '01755667788',
        submittedTxId: 'WRONG12345',
      });
    expect(wrongTx.body.verificationOutcome).toBe('AUTO_PENDING_SMS');
    expect(wrongTx.body.invoice.status).toBe('AUTO_VERIFICATION_PENDING');

    // 4. Correct TxID + Wrong Sender does NOT mark PAID
    const wrongSender = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${invoiceRef}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({
        providerCode: 'BKASH',
        senderNumber: '01900000000',
        submittedTxId: 'BK998877AA',
      });
    expect(wrongSender.body.verificationOutcome).toBe('MANUAL_VERIFICATION_PENDING');
    expect(wrongSender.body.invoice.status).not.toBe('PAID');

    // 5. Correct Sender + Correct TxID + Exact Full Amount -> AUTO PAID!
    const validAttempt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${invoiceRef}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({
        providerCode: 'BKASH',
        senderNumber: '+8801755667788', // normalized automatically
        submittedTxId: 'bk998877aa',
      });
    expect(validAttempt.status).toBe(201);
    expect(validAttempt.body.verificationOutcome).toBe('AUTO_PAID');
    expect(validAttempt.body.invoice.status).toBe('PAID');

    // 6. Replaying same TxID on a second invoice MUST be blocked!
    const inv2Res = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({
        businessRef: 'ORD-REPLAY-2',
        expectedAmountMinor: 150000,
        providerCode: 'BKASH',
      });
    const replayAttempt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${inv2Res.body.invoice.invoice_ref}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({
        providerCode: 'BKASH',
        senderNumber: '01755667788',
        submittedTxId: 'BK998877AA',
      });
    expect(replayAttempt.body.verificationOutcome).toBe('REJECTED_REPLAY_TXID');
    expect(replayAttempt.body.invoice.status).toBe('UNPAID');
  });

  it('rejects partial/underpayment and holds overpayment for manual review', async () => {
    const invRes = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({
        businessRef: 'ORD-PARTIAL-1',
        expectedAmountMinor: 200000, // 2000 BDT
        providerCode: 'NAGAD',
        receivingAccountId: accNagadAId,
      });
    const ref = invRes.body.invoice.invoice_ref;

    // Underpayment attempt (1000 BDT)
    const underRes = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${ref}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({
        providerCode: 'NAGAD',
        senderNumber: '01812345678',
        submittedTxId: 'NGUNDER11',
        submittedAmountMinor: 100000,
      });
    expect(underRes.body.verificationOutcome).toBe('REJECTED_AMOUNT_MISMATCH');
    expect(underRes.body.invoice.status).toBe('UNPAID');

    // SMS arrives with overpayment (2500 BDT)
    const smsBody = {
      senderAddress: 'NAGAD',
      body: 'Money Received. Amount: Tk 2500.00 Sender: 01812345678 TxnID: NGOVER2233',
      receivedAt: new Date().toISOString(),
      simSlot: 1,
    };
    const smsHeaders = signDeviceHeaders({
      deviceId: deviceA1Id,
      secret: deviceA1Secret,
      method: 'POST',
      path: '/api/v1/sms/events',
      body: smsBody,
    });
    await request(app).post('/api/v1/sms/events').set(smsHeaders).send(smsBody);

    const overRes = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${ref}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({
        providerCode: 'NAGAD',
        senderNumber: '01812345678',
        submittedTxId: 'NGOVER2233',
      });
    expect(overRes.body.verificationOutcome).toBe('OVERPAID_MANUAL_REVIEW');
    expect(overRes.body.invoice.status).toBe('OVERPAID');
  });

  it('queues missing TxID for manual verification and records admin confirmation & rejection', async () => {
    const invRes = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({
        businessRef: 'ORD-MANUAL-1',
        expectedAmountMinor: 80000,
        providerCode: 'BKASH',
        receivingAccountId: accBkashAId,
      });
    const invId = invRes.body.invoice.id;

    // Submit without TxID
    const manualAtt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${invRes.body.invoice.invoice_ref}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({
        providerCode: 'BKASH',
        senderNumber: '01733445566',
      });
    expect(manualAtt.status).toBe(201);
    expect(manualAtt.body.verificationOutcome).toBe('MANUAL_VERIFICATION_PENDING');
    expect(manualAtt.body.invoice.status).toBe('MANUAL_VERIFICATION_PENDING');

    // SMS arrives matching sender & amount (still MUST NOT auto-approve because customer didn't give TxID!)
    const smsBody = {
      senderAddress: 'bKash',
      body: 'You have received Tk 800.00 from 01733445566. TrxID BKMAN77889',
      receivedAt: new Date().toISOString(),
    };
    const smsRes = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: deviceA1Id,
          secret: deviceA1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsBody,
        })
      )
      .send(smsBody);
    expect(smsRes.body.autoSettledInvoiceId).toBeNull();

    // Invoice remains MANUAL_VERIFICATION_PENDING
    const checkInv = await request(app)
      .get(`/api/v1/integrations/ext/invoices/${invId}/status`)
      .set('X-Api-Key', extKeyA);
    expect(checkInv.body.status).toBe('MANUAL_VERIFICATION_PENDING');

    // Admin manually confirms with linked transaction evidence & reason
    const confirmRes = await request(app)
      .post(`/api/v1/admin/verifications/${manualAtt.body.attempt.id}/confirm`)
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({
        reason: 'Verified bank/bKash ledger settlement independently',
        transactionId: smsRes.body.transactionId,
      });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.invoice.status).toBe('PAID');

    // Test manual rejection on another invoice
    const inv2 = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({ businessRef: 'ORD-MAN-REJ', expectedAmountMinor: 40000, providerCode: 'BKASH' });
    const att2 = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${inv2.body.invoice.invoice_ref}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({ providerCode: 'BKASH', senderNumber: '01711223344' });

    const rejRes = await request(app)
      .post(`/api/v1/admin/verifications/${att2.body.attempt.id}/reject`)
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({ reason: 'No funds received in merchant statement' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.invoice.status).toBe('REJECTED');
  });

  it('deduplicates duplicate SMS from same device and across multiple devices', async () => {
    const smsBody = {
      senderAddress: 'bKash',
      body: 'You have received Tk 950.00 from 01799887766. TrxID BKDUP55667',
      receivedAt: '2026-12-01T11:00:00.000Z',
    };

    const res1 = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: deviceA1Id,
          secret: deviceA1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsBody,
        })
      )
      .send(smsBody);
    expect(res1.status).toBe(201);
    expect(res1.body.status).toBe('PARSED');

    // Same device resends exact SMS -> DUPLICATE_DEVICE_SMS
    const resDupSame = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: deviceA1Id,
          secret: deviceA1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsBody,
        })
      )
      .send(smsBody);
    expect(resDupSame.status).toBe(200);
    expect(resDupSame.body.status).toBe('DUPLICATE_DEVICE_SMS');

    // Second device receives identical SMS -> DUPLICATE_TRANSACTION
    const resDupOtherDevice = await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: deviceA2Id,
          secret: deviceA2Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsBody,
        })
      )
      .send(smsBody);
    expect(resDupOtherDevice.status).toBe(200);
    expect(resDupOtherDevice.body.status).toBe('DUPLICATE_TRANSACTION');
    expect(resDupOtherDevice.body.transactionId).toBe(res1.body.transactionId);
  });

  it('prevents concurrent race conditions from settling two invoices with one transaction', async () => {
    const smsBody = {
      senderAddress: 'bKash',
      body: 'You have received Tk 600.00 from 01766554433. TrxID BKRACE9900',
      receivedAt: new Date().toISOString(),
    };
    await request(app)
      .post('/api/v1/sms/events')
      .set(
        signDeviceHeaders({
          deviceId: deviceA1Id,
          secret: deviceA1Secret,
          method: 'POST',
          path: '/api/v1/sms/events',
          body: smsBody,
        })
      )
      .send(smsBody);

    const inv1 = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({ businessRef: 'RACE-1', expectedAmountMinor: 60000, providerCode: 'BKASH' });
    const inv2 = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({ businessRef: 'RACE-2', expectedAmountMinor: 60000, providerCode: 'BKASH' });

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/integrations/ext/invoices/${inv1.body.invoice.invoice_ref}/attempts`)
        .set('X-Api-Key', extKeyA)
        .send({ providerCode: 'BKASH', senderNumber: '01766554433', submittedTxId: 'BKRACE9900' }),
      request(app)
        .post(`/api/v1/integrations/ext/invoices/${inv2.body.invoice.invoice_ref}/attempts`)
        .set('X-Api-Key', extKeyA)
        .send({ providerCode: 'BKASH', senderNumber: '01766554433', submittedTxId: 'BKRACE9900' }),
    ]);

    const outcomes = [r1.body.verificationOutcome, r2.body.verificationOutcome];
    expect(outcomes).toContain('AUTO_PAID');
    expect(outcomes).toContain('REJECTED_REPLAY_TXID');
  });

  it('blocks expired invoices and supports separate COD workflow', async () => {
    const { getDb } = await import('../server/db/database.js');
    const expInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({
        businessRef: 'EXP-ORDER-1',
        expectedAmountMinor: 50000,
        providerCode: 'BKASH',
      });
    expect(expInv.status).toBe(201);

    // Backdate expires_at to simulate expired invoice
    getDb()
      .prepare(`UPDATE invoices SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`)
      .run(expInv.body.invoice.id);

    const expiredAttempt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${expInv.body.invoice.invoice_ref}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({ providerCode: 'BKASH', senderNumber: '01700000000', submittedTxId: 'EXP12345' });
    expect(expiredAttempt.status).toBe(400);
    expect(expiredAttempt.body.message).toContain('expired');

    const expStatus = await request(app)
      .get(`/api/v1/integrations/ext/invoices/${expInv.body.invoice.invoice_ref}/status`)
      .set('X-Api-Key', extKeyA);
    expect(expStatus.body.status).toBe('EXPIRED');

    const codInv = await request(app)
      .post('/api/v1/integrations/ext/invoices')
      .set('X-Api-Key', extKeyA)
      .send({
        businessRef: 'COD-ORDER-1',
        expectedAmountMinor: 35000,
        paymentChannel: 'COD',
      });
    expect(codInv.status).toBe(201);
    expect(codInv.body.invoice.status).toBe('MANUAL_VERIFICATION_PENDING');

    // Automated MFS attempt rejected on COD invoice
    const codAttempt = await request(app)
      .post(`/api/v1/integrations/ext/invoices/${codInv.body.invoice.invoice_ref}/attempts`)
      .set('X-Api-Key', extKeyA)
      .send({ providerCode: 'BKASH', senderNumber: '01700000000', submittedTxId: 'FAKE1234' });
    expect(codAttempt.status).toBe(400);

    // Authorized cash collection confirms COD
    const codConfirm = await request(app)
      .post(`/api/v1/admin/invoices/${codInv.body.invoice.id}/cod-confirm`)
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({
        collectorRef: 'COURIER-RIDER-12',
        collectedAmountMinor: 35000,
        reason: 'Cash deposited to branch cashier',
      });
    expect(codConfirm.status).toBe(200);
    expect(codConfirm.body.invoice.status).toBe('PAID');
  });

  it('enforces HMAC authentication, nonce replay protection, timestamp window, and device revocation', async () => {
    // 1. Invalid signature
    const badHeaders = signDeviceHeaders({
      deviceId: deviceA1Id,
      secret: 'wrong-secret',
      method: 'GET',
      path: '/api/v1/devices/config',
    });
    const badSigRes = await request(app).get('/api/v1/devices/config').set(badHeaders);
    expect(badSigRes.status).toBe(401);
    expect(badSigRes.body.error).toBe('INVALID_HMAC_SIGNATURE');

    // 2. Timestamp outside 5-minute window
    const staleHeaders = signDeviceHeaders({
      deviceId: deviceA1Id,
      secret: deviceA1Secret,
      method: 'GET',
      path: '/api/v1/devices/config',
      timestampMs: Date.now() - 10 * 60 * 1000,
    });
    const staleRes = await request(app).get('/api/v1/devices/config').set(staleHeaders);
    expect(staleRes.status).toBe(401);
    expect(staleRes.body.error).toBe('TIMESTAMP_OUT_OF_WINDOW');

    // 3. Nonce replay detection
    const replayHeaders = signDeviceHeaders({
      deviceId: deviceA1Id,
      secret: deviceA1Secret,
      method: 'GET',
      path: '/api/v1/devices/config',
      nonce: 'unique-nonce-test-123456',
    });
    const okRes = await request(app).get('/api/v1/devices/config').set(replayHeaders);
    expect(okRes.status).toBe(200);
    const replayRes = await request(app).get('/api/v1/devices/config').set(replayHeaders);
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error).toBe('NONCE_REPLAY_DETECTED');

    // 4. Device revocation immediately blocks access
    const revokeRes = await request(app)
      .post(`/api/v1/admin/devices/${deviceA2Id}/revoke`)
      .set('Authorization', `Bearer ${bizAAdminToken}`)
      .send({ reason: 'Device lost by operator' });
    expect(revokeRes.status).toBe(200);

    const revokedHeaders = signDeviceHeaders({
      deviceId: deviceA2Id,
      secret: deviceA2Secret,
      method: 'GET',
      path: '/api/v1/devices/config',
    });
    const revokedAttempt = await request(app).get('/api/v1/devices/config').set(revokedHeaders);
    expect(revokedAttempt.status).toBe(403);
    expect(revokedAttempt.body.error).toBe('DEVICE_REVOKED');
  });

  it('validates webhook HMAC signatures, replay tolerance, and SSRF protection', async () => {
    const payload = JSON.stringify({ eventType: 'invoice.paid', invoiceRef: 'INV-TEST' });
    const secret = 'whsec_test_secret_1234567890';
    const nowSec = Math.floor(Date.now() / 1000);
    const signed = signWebhookPayload(payload, secret, nowSec);

    expect(verifyWebhookSignature(payload, signed.header, secret, 300, nowSec).valid).toBe(true);
    expect(verifyWebhookSignature(payload, signed.signature, secret, 300, nowSec, signed.timestampSec).valid).toBe(true);
    expect(verifyWebhookSignature(payload, signed.header, secret, 300, nowSec + 500).valid).toBe(false);
    expect(verifyWebhookSignature(payload + 'tamper', signed.header, secret, 300, nowSec).valid).toBe(false);
    expect(verifyWebhookSignature(payload + 'tamper', signed.signature, secret, 300, nowSec, signed.timestampSec).valid).toBe(false);

    // SSRF checks on webhook URL registration
    for (const ssrfUrl of [
      'http://127.0.0.1:8080/hook',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:3000/internal',
      'http://10.0.0.5/admin',
    ]) {
      expect(validateWebhookUrl(ssrfUrl).valid).toBe(false);
      const apiRes = await request(app)
        .put('/api/v1/integrations/ext/webhook')
        .set('X-Api-Key', extKeyA)
        .send({ webhookUrl: ssrfUrl });
      expect(apiRes.status).toBe(400);
      expect(apiRes.body.error).toBe('INVALID_WEBHOOK_URL');
    }
  });
});
