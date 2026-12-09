export const GATEWAY_ORIGIN =
  typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'https://payment.dhroon.xyz';

export const WEBHOOK_PAYLOADS: Array<{
  eventType: string;
  trigger: string;
  payload: Record<string, unknown>;
}> = [
  {
    eventType: 'invoice.paid',
    trigger: 'Sent when an invoice is settled automatically via SMS match or authorized manual review.',
    payload: {
      eventId: 'evt_01JDHROONPAID901',
      eventType: 'invoice.paid',
      occurredAt: '2026-12-01T15:30:12.000Z',
      businessId: 'biz_alpha123',
      data: {
        invoiceId: 'inv_99182736',
        invoiceRef: 'PL-2026-847291',
        status: 'PAID',
        paymentStatus: 'SUCCESSFUL',
        verificationMode: 'AUTO',
        transactionId: 'tx_44556677',
        externalTxId: 'BK882299AA',
        amountMinor: 50000,
        currency: 'BDT',
        paidAt: '2026-12-01T15:30:12.000Z',
      },
    },
  },
  {
    eventType: 'payment.manual_pending',
    trigger: 'Sent when TxID is omitted or sender/amount discrepancies require finance team verification.',
    payload: {
      eventId: 'evt_01JDHROONMAN302',
      eventType: 'payment.manual_pending',
      occurredAt: '2026-12-01T15:31:05.000Z',
      businessId: 'biz_alpha123',
      data: {
        invoiceId: 'inv_99182740',
        invoiceRef: 'PL-2026-847310',
        attemptId: 'att_55001122',
        status: 'MANUAL_VERIFICATION_PENDING',
        paymentStatus: 'REVIEW_REQUIRED',
      },
    },
  },
  {
    eventType: 'invoice.rejected',
    trigger: 'Sent when an invoice is cancelled or a manual verification attempt is rejected.',
    payload: {
      eventId: 'evt_01JDHROONREJ404',
      eventType: 'invoice.rejected',
      occurredAt: '2026-12-01T15:35:00.000Z',
      businessId: 'biz_alpha123',
      data: {
        invoiceId: 'inv_99182740',
        invoiceRef: 'PL-2026-847310',
        status: 'REJECTED',
        paymentStatus: 'REJECTED',
        reason: 'Sender transaction did not match bank statement',
      },
    },
  },
  {
    eventType: 'invoice.expired',
    trigger: 'Sent automatically when an unpaid invoice passes expires_at without settlement.',
    payload: {
      eventId: 'evt_01JDHROONEXP500',
      eventType: 'invoice.expired',
      occurredAt: '2026-12-01T16:00:00.000Z',
      businessId: 'biz_alpha123',
      data: {
        invoiceId: 'inv_99182799',
        invoiceRef: 'PL-2026-847399',
        status: 'EXPIRED',
        paymentStatus: 'REJECTED',
      },
    },
  },
];

export async function computeBrowserHmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildAndroidMarkdown(pairingTokenValue: string) {
  return `# Dhroon PayLedger — Android Pairing Documentation

Base URL: ${GATEWAY_ORIGIN}

## Step 1 — Issue a Pairing Token
Generate a pairing token from the Operations Console (**Android Phones & API -> Pair an Android Phone**) or \`POST /api/v1/admin/devices/pairing-token\`. It stays valid until an administrator deletes it.

## Step 2 — Initial Device Registration (\`POST /api/v1/devices/enroll\`)
Exchange the \`pairingToken\` for \`deviceId\` and your one-time \`hmacSecret\` (store securely in Android Keystore):
\`\`\`bash
curl -X POST ${GATEWAY_ORIGIN}/api/v1/devices/enroll \\
  -H "Content-Type: application/json" \\
  -d '{
    "pairingToken": "${pairingTokenValue}",
    "deviceUid": "ANDROID-UID-01",
    "deviceName": "Dhaka SIM Hub",
    "appVersion": "2.1.0",
    "simInfo": [{ "slot": 0, "carrier": "Grameenphone", "number": "01711000001" }]
  }'
\`\`\`

## Step 3 — Poll Approval & Fetch Config
- Admin approves the device in **Paired Android Phones** (\`POST /api/v1/admin/devices/:id/approve\`).
- Poll \`GET /api/v1/devices/status\` (allowed while \`PENDING_APPROVAL\`).
- Once \`ACTIVE\`, fetch assigned SIM/receiving accounts via \`GET /api/v1/devices/config\`.

## Step 4 — Heartbeat Transmission (\`POST /api/v1/devices/heartbeat\`)
Send periodic heartbeats every 60 seconds with battery, network, pending queue depth, and reboot telemetry:
\`\`\`bash
curl -X POST ${GATEWAY_ORIGIN}/api/v1/devices/heartbeat \\
  -H "Content-Type: application/json" \\
  -H "X-Device-Id: <DEVICE_ID>" \\
  -H "X-Timestamp: <CURRENT_EPOCH_MS>" \\
  -H "X-Nonce: <RANDOM_NONCE>" \\
  -H "X-Signature: <HMAC_SHA256_HEX>" \\
  -d '{
    "appVersion": "2.1.0",
    "batteryPct": 92,
    "networkType": "4G",
    "isCharging": true,
    "pendingEventCount": 0,
    "lastRebootAt": "2026-12-01T14:00:00.000Z",
    "lastSyncError": null
  }'
\`\`\`

## Step 5 — Canonical HMAC-SHA256 String & Delayed SMS Ingestion
\`\`\`
<HTTP_METHOD>\\n<ORIGINAL_PATH_WITH_QUERY>\\n<X-Timestamp>\\n<X-Nonce>\\n<SHA256_HEX_BODY>
\`\`\`
- Endpoints: \`POST /api/v1/sms/events\` and \`POST /api/v1/sms/events/batch\`
- Preserve original carrier \`receivedAt\` and optional \`capturedAt\`; sign \`X-Timestamp\` with current sync time.
- \`syncStatus\` (\`SYNCED | DUPLICATE | UNPARSED | FAILED\`) is separate from \`paymentStatus\` (\`PENDING_VERIFICATION | REVIEW_REQUIRED | SUCCESSFUL | REJECTED | DUPLICATE\`).
- Powered-off phones cannot capture SMS while powered off; carrier delivery timing after restart is outside app control.
`;
}

export function buildExternalMarkdown(apiKeyValue: string, webhookSecretValue: string) {
  return `# Dhroon PayLedger — Website Integration Guide

Base URL: ${GATEWAY_ORIGIN}

## Quick Overview (For Store Owners)
1. Create an API Key & Webhook Secret from **Connect Website or App (API)**.
2. When a customer clicks **Pay Now** on your website, call \`POST /api/v1/integrations/ext/invoices\` to receive a hosted \`checkoutUrl\`.
3. Redirect the customer to \`checkoutUrl\` (or open it in a popup). They will only see receiving numbers whose linked Android phone is Online, and each Transaction ID can only be used once.
4. As soon as your Android phone receives the payment SMS and matches the TrxID, PayLedger sends an \`invoice.paid\` webhook to your website to mark the order Paid automatically.

## 1. Authentication
Include header \`X-Api-Key: ${apiKeyValue}\` on all \`/api/v1/integrations/ext/*\` requests.

## 2. Create Idempotent Invoice
\`\`\`bash
curl -X POST ${GATEWAY_ORIGIN}/api/v1/integrations/ext/invoices \\
  -H "X-Api-Key: ${apiKeyValue}" \\
  -H "Idempotency-Key: order-1042-1" \\
  -H "Content-Type: application/json" \\
  -d '{
    "businessRef": "ORDER-1042",
    "expectedAmountMinor": 50000,
    "currency": "BDT",
    "providerCode": "BKASH",
    "paymentChannel": "MFS_TRANSFER"
  }'
\`\`\`

## 3. Submit Payment Attempt
\`\`\`bash
curl -X POST ${GATEWAY_ORIGIN}/api/v1/integrations/ext/invoices/PL-2026-XXXXXX/attempts \\
  -H "X-Api-Key: ${apiKeyValue}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "providerCode": "BKASH",
    "senderNumber": "01711223344",
    "submittedTxId": "BK882299AA",
    "submittedAmountMinor": 50000
  }'
\`\`\`

## 4. Poll Status
\`GET ${GATEWAY_ORIGIN}/api/v1/integrations/ext/invoices/PL-2026-XXXXXX/status\`

## 5. Webhook Verification
Verify \`X-DHROON-SIGNATURE\` (HMAC-SHA256 hex) paired with \`X-DHROON-TIMESTAMP\` using secret \`${webhookSecretValue}\` over \`\${timestamp}.\${rawJsonBody}\`.
`;
}

export function buildIntegrationSnippets(
  pairingTokenValue: string,
  apiKeyValue: string,
  webhookSecretValue: string
) {
  return {
    developerHandoffMessage: `PayLedger Website Payment Setup Details
----------------------------------------
Gateway Base URL: ${GATEWAY_ORIGIN}
API Key (X-Api-Key): ${apiKeyValue}
Webhook Secret: ${webhookSecretValue}

How to connect (3 steps):
1. When customer clicks "Pay Now", call POST ${GATEWAY_ORIGIN}/api/v1/integrations/ext/invoices with header "X-Api-Key" and redirect customer to the returned "checkoutUrl".
2. Receive payment confirmation webhook (eventType: "invoice.paid") at our website Webhook URL.
3. Verify header "X-DHROON-SIGNATURE" using HMAC-SHA256("<X-DHROON-TIMESTAMP>.<rawBody>", Webhook Secret) and mark order Paid.`,
    androidEnrollSnippet: `curl -X POST ${GATEWAY_ORIGIN}/api/v1/devices/enroll \\
  -H "Content-Type: application/json" \\
  -d '{
    "pairingToken": "${pairingTokenValue}",
    "deviceUid": "ANDROID-UID-01",
    "deviceName": "Dhaka SIM Hub",
    "appVersion": "2.1.0",
    "simInfo": [
      { "slot": 0, "carrier": "Grameenphone", "number": "01711000001" }
    ]
  }'`,
    androidEnrollResponse: `{
  "deviceId": "dev_abc123",
  "businessId": "biz_xxxxxxxx",
  "deviceUid": "ANDROID-UID-01",
  "status": "PENDING_APPROVAL",
  "hmacSecret": "<64-char-hex-secret-shown-once>",
  "hmacAlgorithm": "HMAC-SHA256"
}`,
    androidHeartbeatSnippet: `curl -X POST ${GATEWAY_ORIGIN}/api/v1/devices/heartbeat \\
  -H "Content-Type: application/json" \\
  -H "X-Device-Id: dev_abc123" \\
  -H "X-Timestamp: <CURRENT_EPOCH_MS>" \\
  -H "X-Nonce: <RANDOM_NONCE_12_TO_128>" \\
  -H "X-Signature: <HMAC_SHA256_HEX>" \\
  -d '{
    "appVersion": "2.1.0",
    "batteryPct": 92,
    "networkType": "4G",
    "isCharging": true,
    "pendingEventCount": 0,
    "lastRebootAt": "2026-12-01T14:00:00.000Z",
    "lastSyncError": null
  }'`,
    androidHeartbeatResponse: `{
  "ok": true,
  "deviceId": "dev_abc123",
  "status": "ACTIVE",
  "health": {
    "isOnline": true,
    "offlineDurationSec": 0,
    "offlineThresholdSec": 300,
    "pendingEventCount": 0
  },
  "serverTime": "2026-12-01T15:40:00.000Z"
}`,
    androidHmacSnippet: `Canonical String:
<METHOD>\\n<PATH_WITH_QUERY>\\n<X-Timestamp>\\n<X-Nonce>\\n<SHA256_HEX(rawJsonBody)>

Example Headers:
X-Device-Id: dev_abc123
X-Timestamp: 1796142000000
X-Nonce: 8a1f3c9b2e7041d5a6
X-Signature: lowercase_hex(HMAC_SHA256(hmacSecret, canonicalString))`,
    androidSmsSnippet: `curl -X POST ${GATEWAY_ORIGIN}/api/v1/sms/events/batch \\
  -H "Content-Type: application/json" \\
  -H "X-Device-Id: <DEVICE_ID>" \\
  -H "X-Timestamp: <CURRENT_EPOCH_MS>" \\
  -H "X-Nonce: <RANDOM_NONCE>" \\
  -H "X-Signature: <HMAC_SHA256_HEX>" \\
  -d '{
    "pendingEventCount": 0,
    "events": [{
      "clientEventId": "android-evt-001",
      "senderAddress": "bKash",
      "body": "You have received Tk 500.00 from 01711223344. Fee Tk 0.00. TrxID BK882299AA",
      "receivedAt": "2026-12-01T10:15:00.000Z",
      "capturedAt": "2026-12-01T10:15:01.000Z",
      "simSlot": 0,
      "retryCount": 0
    }]
  }'`,
    extInvoiceSnippet: `curl -X POST ${GATEWAY_ORIGIN}/api/v1/integrations/ext/invoices \\
  -H "X-Api-Key: ${apiKeyValue}" \\
  -H "Idempotency-Key: order-1042-attempt-1" \\
  -H "Content-Type: application/json" \\
  -d '{
    "businessRef": "ORDER-1042",
    "expectedAmountMinor": 50000,
    "currency": "BDT",
    "providerCode": "BKASH",
    "paymentChannel": "MFS_TRANSFER",
    "expiresInSeconds": 1800
  }'`,
    extAttemptSnippet: `curl -X POST ${GATEWAY_ORIGIN}/api/v1/integrations/ext/invoices/PL-2026-XXXXXX/attempts \\
  -H "X-Api-Key: ${apiKeyValue}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "providerCode": "BKASH",
    "senderNumber": "01711223344",
    "submittedTxId": "BK882299AA",
    "submittedAmountMinor": 50000
  }'`,
    extWebhookSnippet: `import crypto from 'node:crypto';

export function verifyDhroonWebhook(
  rawBody: string,
  sigHeader: string, // X-DHROON-SIGNATURE
  tsHeader: string,  // X-DHROON-TIMESTAMP
  secret = '${webhookSecretValue}'
) {
  const ts = Number(tsHeader);
  if (!Number.isFinite(ts) || !sigHeader || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(\`\${ts}.\${rawBody}\`).digest('hex');
  const a = Buffer.from(sigHeader.trim().toLowerCase(), 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}`,
  };
}
