import React, { useState } from 'react';
import { BookOpen, Check, Copy, Download, KeyRound, Smartphone } from 'lucide-react';

export type DocSection = 'android' | 'external';

interface IntegrationDocsPanelProps {
  activeDoc: DocSection;
  onSelectDoc: (doc: DocSection) => void;
  issuedPairingToken?: string | null;
  issuedIntegrationCreds?: { apiKey: string; webhookSecret: string } | null;
}

function CodeBlock({
  label,
  code,
  id,
  copiedId,
  onCopy,
}: {
  label: string;
  code: string;
  id: string;
  copiedId: string | null;
  onCopy: (id: string, value: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-700">{label}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          {copiedId === id ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copiedId === id ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="text-xs font-mono bg-slate-900 text-slate-100 rounded-lg p-3.5 overflow-x-auto leading-relaxed">
        {code}
      </pre>
    </div>
  );
}

export function IntegrationDocsPanel({
  activeDoc,
  onSelectDoc,
  issuedPairingToken,
  issuedIntegrationCreds,
}: IntegrationDocsPanelProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const origin = 'https://payment.dhroon.xyz';

  const pairingTokenValue = issuedPairingToken || 'plpair_YOUR_PAIRING_TOKEN';
  const apiKeyValue = issuedIntegrationCreds?.apiKey || 'pl_live_YOUR_API_KEY';
  const webhookSecretValue = issuedIntegrationCreds?.webhookSecret || 'whsec_YOUR_WEBHOOK_SECRET';

  async function handleCopy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  }

  function handleDownloadMarkdown() {
    const filename =
      activeDoc === 'android' ? 'ANDROID_PAIRING_GUIDE.md' : 'EXTERNAL_API_INTEGRATION_GUIDE.md';
    const content = activeDoc === 'android' ? buildAndroidMarkdown() : buildExternalMarkdown();
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function buildAndroidMarkdown() {
    return `# Dhroon PayLedger — Android Pairing Documentation

Base URL: ${origin}

## Step 1 — Issue a Pairing Token
Generate a pairing token from the Operations Console (**Devices & API -> Pair an Android Phone**) or \`POST /api/v1/admin/devices/pairing-token\`. It stays valid until an administrator deletes it.

## Step 2 — Initial Device Registration (\`POST /api/v1/devices/enroll\`)
Exchange the \`pairingToken\` for \`deviceId\` and your one-time \`hmacSecret\` (store securely in Android Keystore):
\`\`\`bash
curl -X POST ${origin}/api/v1/devices/enroll \\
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
- Admin approves the device in **Enrolled Android Devices** (\`POST /api/v1/admin/devices/:id/approve\`).
- Poll \`GET /api/v1/devices/status\` (allowed while \`PENDING_APPROVAL\`).
- Once \`ACTIVE\`, fetch assigned SIM/receiving accounts via \`GET /api/v1/devices/config\`.

## Step 4 — Heartbeat Transmission (\`POST /api/v1/devices/heartbeat\`)
Send periodic heartbeats every 60 seconds with battery, network, pending queue depth, and reboot telemetry:
\`\`\`bash
curl -X POST ${origin}/api/v1/devices/heartbeat \\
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

  function buildExternalMarkdown() {
    return `# Dhroon PayLedger — External API & Webhook Integration Guide

Base URL: ${origin}

## 1. Authentication
Include header \`X-Api-Key: ${apiKeyValue}\` on all \`/api/v1/integrations/ext/*\` requests.

## 2. Create Idempotent Invoice
\`\`\`bash
curl -X POST ${origin}/api/v1/integrations/ext/invoices \\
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
curl -X POST ${origin}/api/v1/integrations/ext/invoices/PL-2026-XXXXXX/attempts \\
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
\`GET ${origin}/api/v1/integrations/ext/invoices/PL-2026-XXXXXX/status\`

## 5. Webhook Verification
Verify \`X-DHROON-SIGNATURE\` (HMAC-SHA256 hex) paired with \`X-DHROON-TIMESTAMP\` using secret \`${webhookSecretValue}\` over \`\${timestamp}.\${rawJsonBody}\`.
`;
  }

  const androidEnrollSnippet = `curl -X POST ${origin}/api/v1/devices/enroll \\
  -H "Content-Type: application/json" \\
  -d '{
    "pairingToken": "${pairingTokenValue}",
    "deviceUid": "ANDROID-UID-01",
    "deviceName": "Dhaka SIM Hub",
    "appVersion": "2.1.0",
    "simInfo": [
      { "slot": 0, "carrier": "Grameenphone", "number": "01711000001" }
    ]
  }'`;

  const androidEnrollResponse = `{
  "deviceId": "dev_abc123",
  "businessId": "biz_xxxxxxxx",
  "deviceUid": "ANDROID-UID-01",
  "status": "PENDING_APPROVAL",
  "hmacSecret": "<64-char-hex-secret-shown-once>",
  "hmacAlgorithm": "HMAC-SHA256"
}`;

  const androidHeartbeatSnippet = `curl -X POST ${origin}/api/v1/devices/heartbeat \\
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
  }'`;

  const androidHeartbeatResponse = `{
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
}`;

  const androidHmacSnippet = `Canonical String:
<METHOD>\\n<PATH_WITH_QUERY>\\n<X-Timestamp>\\n<X-Nonce>\\n<SHA256_HEX(rawJsonBody)>

Example Headers:
X-Device-Id: dev_abc123
X-Timestamp: 1796142000000
X-Nonce: 8a1f3c9b2e7041d5a6
X-Signature: lowercase_hex(HMAC_SHA256(hmacSecret, canonicalString))`;

  const androidSmsSnippet = `curl -X POST ${origin}/api/v1/sms/events/batch \\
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
  }'`;

  const extInvoiceSnippet = `curl -X POST ${origin}/api/v1/integrations/ext/invoices \\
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
  }'`;

  const extAttemptSnippet = `curl -X POST ${origin}/api/v1/integrations/ext/invoices/PL-2026-XXXXXX/attempts \\
  -H "X-Api-Key: ${apiKeyValue}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "providerCode": "BKASH",
    "senderNumber": "01711223344",
    "submittedTxId": "BK882299AA",
    "submittedAmountMinor": 50000
  }'`;

  const extWebhookSnippet = `import crypto from 'node:crypto';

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
}`;

  return (
    <section
      id="developer-integration-docs"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <BookOpen className="w-4 h-4" />
          <span>Integration Documentation & Setup Reference</span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => onSelectDoc('android')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeDoc === 'android'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>Android Pairing Documentation</span>
            </button>
            <button
              type="button"
              onClick={() => onSelectDoc('external')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeDoc === 'external'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>External API Guide</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleDownloadMarkdown}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download .md</span>
          </button>
        </div>
      </div>

      {activeDoc === 'android' ? (
        <div className="p-5 space-y-6">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Android Pairing Documentation</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Follow these steps in order to exchange a pairing token (valid until deleted by admin), store the device HMAC secret, obtain approval, and transmit periodic heartbeats and SMS events to <span className="font-mono text-slate-700">{origin}</span>.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">01. Issue Token</div>
              <p className="text-slate-600 leading-relaxed">
                Generate a <span className="font-mono">plpair_</span> token in the form above (valid until deleted).
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">02. Initial Registration</div>
              <p className="text-slate-600 leading-relaxed">
                Call <span className="font-mono">POST /api/v1/devices/enroll</span> and store the one-time <span className="font-mono">hmacSecret</span> in Android Keystore.
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">03. Poll &amp; Approve</div>
              <p className="text-slate-600 leading-relaxed">
                Device polls <span className="font-mono">GET /api/v1/devices/status</span> while Admin clicks Approve above.
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">04. Sync Config &amp; Heartbeat</div>
              <p className="text-slate-600 leading-relaxed">
                Fetch SIM rules via <span className="font-mono">/config</span> and send <span className="font-mono">POST /api/v1/devices/heartbeat</span> every 60s.
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">05. Delayed-Safe SMS Sync</div>
              <p className="text-slate-600 leading-relaxed">
                Keep original <span className="font-mono">receivedAt</span> on retries; sign <span className="font-mono">X-Timestamp</span> at upload time.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <CodeBlock
              id="android-enroll"
              label="Step 2A — Initial Registration (POST /api/v1/devices/enroll)"
              code={androidEnrollSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
            <CodeBlock
              id="android-enroll-res"
              label="Step 2B — Expected Registration Response (201 Created)"
              code={androidEnrollResponse}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <CodeBlock
              id="android-heartbeat"
              label="Step 4A — Heartbeat Transmission (POST /api/v1/devices/heartbeat)"
              code={androidHeartbeatSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
            <CodeBlock
              id="android-heartbeat-res"
              label="Step 4B — Expected Heartbeat Response (200 OK)"
              code={androidHeartbeatResponse}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <CodeBlock
              id="android-hmac"
              label="HMAC-SHA256 Canonical Signing Format"
              code={androidHmacSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
            <CodeBlock
              id="android-sms"
              label="Step 5 — Batch / Delayed SMS Ingestion (POST /api/v1/sms/events/batch)"
              code={androidSmsSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-2 px-3.5 font-medium">Method &amp; Endpoint</th>
                  <th className="py-2 px-3.5 font-medium">Authentication</th>
                  <th className="py-2 px-3.5 font-medium">Purpose</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/devices/enroll</td>
                  <td className="py-2 px-3.5 text-slate-600">One-time <span className="font-mono">pairingToken</span></td>
                  <td className="py-2 px-3.5 text-slate-600">Initial registration; returns <span className="font-mono">deviceId</span> and one-time <span className="font-mono">hmacSecret</span></td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">GET /api/v1/devices/status</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (allows <span className="font-mono">PENDING_APPROVAL</span>)</td>
                  <td className="py-2 px-3.5 text-slate-600">Poll administrator approval or revocation status</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">GET /api/v1/devices/config</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (<span className="font-mono">ACTIVE</span> only)</td>
                  <td className="py-2 px-3.5 text-slate-600">Download assigned receiving accounts, SIM slot mappings, and provider SMS rules</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/devices/heartbeat</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (<span className="font-mono">ACTIVE</span> only)</td>
                  <td className="py-2 px-3.5 text-slate-600">Report battery, network, pending queue depth, reboot timestamp, and clear offline alerts</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/sms/events</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (<span className="font-mono">ACTIVE</span> only)</td>
                  <td className="py-2 px-3.5 text-slate-600">Ingest single SMS event with <span className="font-mono">clientEventId</span> idempotency</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/sms/events/batch</td>
                  <td className="py-2 px-3.5 text-slate-600">HMAC (<span className="font-mono">ACTIVE</span> only)</td>
                  <td className="py-2 px-3.5 text-slate-600">Flush 1–100 queued/delayed SMS events after outage or device reboot</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3.5 leading-relaxed">
            <span className="font-semibold text-slate-900">Operational Rules:</span> Sync status (
            <span className="font-mono">SYNCED / DUPLICATE / UNPARSED / FAILED</span>) does not authorize payment success. Only backend rules or manual confirmation move <span className="font-mono">payment_status</span> to <span className="font-mono">SUCCESSFUL</span>. Powered-off Android devices cannot capture SMS while off; delayed carrier delivery after restart is supported when received.
          </div>
        </div>
      ) : (
        <div className="p-5 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">01. Register Client</div>
              <p className="text-slate-600 leading-relaxed">
                Create an integration to receive your one-time <span className="font-mono">pl_live_</span> API key and webhook secret.
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">02. Issue Invoices</div>
              <p className="text-slate-600 leading-relaxed">
                Pass minor currency units and <span className="font-mono">Idempotency-Key</span> to prevent duplicate orders.
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">03. Submit Attempts</div>
              <p className="text-slate-600 leading-relaxed">
                Auto-verification requires TxID, sender, and full amount. Omitting TxID queues manual review.
              </p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
              <div className="font-semibold text-slate-900">04. Poll &amp; Verify Webhooks</div>
              <p className="text-slate-600 leading-relaxed">
                Poll <span className="font-mono">payment_status</span> or verify <span className="font-mono">X-DHROON-SIGNATURE</span> paired with <span className="font-mono">X-DHROON-TIMESTAMP</span> on callbacks.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <CodeBlock
              id="ext-invoice"
              label="Step A — Create Invoice (POST /api/v1/integrations/ext/invoices)"
              code={extInvoiceSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
            <CodeBlock
              id="ext-attempt"
              label="Step B — Submit Payment Proof (POST /api/v1/integrations/ext/invoices/:ref/attempts)"
              code={extAttemptSnippet}
              copiedId={copiedId}
              onCopy={handleCopy}
            />
          </div>

          <CodeBlock
            id="ext-webhook"
            label="Step C — Verify Outbound Webhook Signature (Node.js / TypeScript)"
            code={extWebhookSnippet}
            copiedId={copiedId}
            onCopy={handleCopy}
          />

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-2 px-3.5 font-medium">Method & Endpoint</th>
                  <th className="py-2 px-3.5 font-medium">Purpose</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">GET /api/v1/integrations/ext/invoices/:invoiceRef/status</td>
                  <td className="py-2 px-3.5 text-slate-600">Check authoritative workflow <span className="font-mono">status</span> and canonical <span className="font-mono">payment_status</span></td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">GET /api/v1/integrations/ext/transactions/:txId</td>
                  <td className="py-2 px-3.5 text-slate-600">Inspect verified transaction details scoped to the authenticated business</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">PUT /api/v1/integrations/ext/webhook</td>
                  <td className="py-2 px-3.5 text-slate-600">Configure SSRF-validated HTTPS callback URL and event filters</td>
                </tr>
                <tr>
                  <td className="py-2 px-3.5 font-mono text-slate-900">POST /api/v1/integrations/ext/webhook/rotate-secret</td>
                  <td className="py-2 px-3.5 text-slate-600">Rotate <span className="font-mono">whsec_</span> signing secret without downtime</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
