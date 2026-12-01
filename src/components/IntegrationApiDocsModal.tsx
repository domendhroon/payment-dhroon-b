import React, { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, ShieldCheck, X } from 'lucide-react';

interface IntegrationApiDocsModalProps {
  open: boolean;
  onClose: () => void;
  apiKeyHint?: string | null;
  webhookSecretHint?: string | null;
}

type ModalTab = 'headers' | 'hmac' | 'webhooks';

const WEBHOOK_PAYLOADS: Array<{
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

async function computeBrowserHmacHex(secret: string, message: string): Promise<string> {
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

export function IntegrationApiDocsModal({
  open,
  onClose,
  apiKeyHint,
  webhookSecretHint,
}: IntegrationApiDocsModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('headers');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Interactive HMAC signature tester state
  const [sampleTimestamp, setSampleTimestamp] = useState(() => String(Math.floor(Date.now() / 1000)));
  const [sampleSecret, setSampleSecret] = useState(webhookSecretHint || 'whsec_test_secret_1234567890');
  const [sampleBody, setSampleBody] = useState(() =>
    JSON.stringify(WEBHOOK_PAYLOADS[0].payload)
  );
  const [computedSig, setComputedSig] = useState<string>('');

  useEffect(() => {
    if (webhookSecretHint) {
      setSampleSecret(webhookSecretHint);
    }
  }, [webhookSecretHint]);

  useEffect(() => {
    let active = true;
    computeBrowserHmacHex(sampleSecret, `${sampleTimestamp}.${sampleBody}`)
      .then((hex) => {
        if (active) setComputedSig(hex);
      })
      .catch(() => {
        if (active) setComputedSig('');
      });
    return () => {
      active = false;
    };
  }, [sampleSecret, sampleTimestamp, sampleBody]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function handleCopy(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard unavailable
    }
  }

  const resolvedApiKey = apiKeyHint || 'pl_live_YOUR_API_KEY';
  const nodeVerifyCode = `import crypto from 'node:crypto';

export function verifyDhroonSignature(
  rawBody: string,
  signatureHeader: string,   // X-DHROON-SIGNATURE
  timestampHeader: string,   // X-DHROON-TIMESTAMP (Unix seconds)
  webhookSecret: string
): boolean {
  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp) || !signatureHeader) return false;

  // Enforce 5-minute replay tolerance window
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > 300) return false;

  // Canonical string: "<X-DHROON-TIMESTAMP>.<RAW_UTF8_JSON_BODY>"
  const signedPayload = \`\${timestamp}.\${rawBody}\`;
  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(signedPayload)
    .digest('hex');

  const actualBuf = Buffer.from(signatureHeader.trim().toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}`;

  const curlRequestSample = `curl -X POST https://payment.dhroon.xyz/api/v1/integrations/ext/invoices \\
  -H "Content-Type: application/json" \\
  -H "X-Api-Key: ${resolvedApiKey}" \\
  -H "Idempotency-Key: order-1042-attempt-1" \\
  -d '{
    "businessRef": "ORDER-1042",
    "expectedAmountMinor": 50000,
    "currency": "BDT",
    "providerCode": "BKASH",
    "paymentChannel": "MFS_TRANSFER"
  }'`;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="integration-api-modal-title"
    >
      <div
        className="bg-white border border-slate-200 rounded-xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-slate-900" />
            <div>
              <h2 id="integration-api-modal-title" className="text-base font-semibold text-slate-900">
                Integration API Reference
              </h2>
              <p className="text-xs text-slate-500">
                https://payment.dhroon.xyz · Request Headers · HMAC Signature Calculation · Webhook Payloads
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Integration API Documentation"
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('headers')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'headers' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Request Headers
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('hmac')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'hmac' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              HMAC Signature Calculation
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('webhooks')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'webhooks' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Webhook Payloads
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="p-6 overflow-y-auto space-y-6 text-xs text-slate-700">
          {activeTab === 'headers' && (
            <div className="space-y-6">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2">
                  Outbound Webhook & Signed Request Headers
                </h3>
                <div className="border border-slate-200 rounded-lg overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                        <th className="py-2.5 px-4 font-medium">Header</th>
                        <th className="py-2.5 px-4 font-medium">Direction</th>
                        <th className="py-2.5 px-4 font-medium">Format & Purpose</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      <tr>
                        <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">X-DHROON-SIGNATURE</td>
                        <td className="py-2.5 px-4 text-slate-600">Webhook -&gt; Client</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          Lowercase hex <span className="font-mono">HMAC-SHA256(webhookSecret, &quot;&#36;&#123;timestamp&#125;.&#36;&#123;rawBody&#125;&quot;)</span>. Verify with constant-time comparison.
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">X-DHROON-TIMESTAMP</td>
                        <td className="py-2.5 px-4 text-slate-600">Webhook -&gt; Client</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          Unix epoch seconds (integer). Reject requests older than <span className="font-mono tabular-nums">300</span> seconds to stop replay attacks.
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-mono font-medium text-slate-900">X-DHROON-EVENT-ID</td>
                        <td className="py-2.5 px-4 text-slate-600">Webhook -&gt; Client</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          Unique delivery event ID (e.g. <span className="font-mono">evt_...</span>) for idempotent client processing.
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-mono font-medium text-slate-900">X-DHROON-EVENT-TYPE</td>
                        <td className="py-2.5 px-4 text-slate-600">Webhook -&gt; Client</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          Event name: <span className="font-mono">invoice.paid</span>, <span className="font-mono">payment.manual_pending</span>, <span className="font-mono">invoice.rejected</span>, or <span className="font-mono">invoice.expired</span>.
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">X-Api-Key</td>
                        <td className="py-2.5 px-4 text-slate-600">Client -&gt; PayLedger</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          Required on all <span className="font-mono">/api/v1/integrations/ext/*</span> calls (<span className="font-mono">pl_live_...</span>). Strictly tenant-scoped.
                        </td>
                      </tr>
                      <tr>
                        <td className="py-2.5 px-4 font-mono font-medium text-slate-900">Idempotency-Key</td>
                        <td className="py-2.5 px-4 text-slate-600">Client -&gt; PayLedger</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          Unique per-order key on invoice creation to prevent duplicate invoices across network retries.
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">Example Authenticated API Call</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('modal-curl', curlRequestSample)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedId === 'modal-curl' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedId === 'modal-curl' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="font-mono bg-slate-900 text-slate-100 rounded-lg p-4 overflow-x-auto leading-relaxed">
                  {curlRequestSample}
                </pre>
              </div>
            </div>
          )}

          {activeTab === 'hmac' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                  <div className="font-semibold text-slate-900">01. Build Signed String</div>
                  <p className="text-slate-600 leading-relaxed">
                    Concatenate the string <span className="font-mono">X-DHROON-TIMESTAMP</span>, a literal period (<span className="font-mono">.</span>), and the raw UTF-8 JSON body.
                  </p>
                </div>
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                  <div className="font-semibold text-slate-900">02. Compute HMAC-SHA256</div>
                  <p className="text-slate-600 leading-relaxed">
                    Digest <span className="font-mono">&quot;&#36;&#123;timestamp&#125;.&#36;&#123;rawBody&#125;&quot;</span> using your <span className="font-mono">whsec_...</span> webhook secret and encode as lowercase hex.
                  </p>
                </div>
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                  <div className="font-semibold text-slate-900">03. Timing-Safe Check</div>
                  <p className="text-slate-600 leading-relaxed">
                    Verify timestamp age <span className="font-mono">&le; 300s</span> and compare against <span className="font-mono">X-DHROON-SIGNATURE</span> with <span className="font-mono">timingSafeEqual</span>.
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">Node.js / TypeScript Verification Reference</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('modal-node-hmac', nodeVerifyCode)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedId === 'modal-node-hmac' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedId === 'modal-node-hmac' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="font-mono bg-slate-900 text-slate-100 rounded-lg p-4 overflow-x-auto leading-relaxed">
                  {nodeVerifyCode}
                </pre>
              </div>

              {/* Interactive HMAC Signature Calculator */}
              <div className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50/70">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-slate-900">
                    <ShieldCheck className="w-4 h-4 text-emerald-700" />
                    <span>Live HMAC-SHA256 Calculator (Test Your Integration)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSampleTimestamp(String(Math.floor(Date.now() / 1000)))}
                    className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer"
                  >
                    Use Current Timestamp
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">X-DHROON-TIMESTAMP (Unix sec)</label>
                    <input
                      value={sampleTimestamp}
                      onChange={(e) => setSampleTimestamp(e.target.value)}
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Webhook Secret (whsec_...)</label>
                    <input
                      value={sampleSecret}
                      onChange={(e) => setSampleSecret(e.target.value)}
                      className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">Raw JSON Request Body</label>
                  <textarea
                    rows={3}
                    value={sampleBody}
                    onChange={(e) => setSampleBody(e.target.value)}
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-lg"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-slate-500">Computed X-DHROON-SIGNATURE</div>
                    <div className="font-mono font-semibold text-emerald-700 break-all mt-0.5">
                      {computedSig || 'Calculating...'}
                    </div>
                  </div>
                  {computedSig && (
                    <button
                      type="button"
                      onClick={() => handleCopy('computed-sig', computedSig)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 shrink-0 cursor-pointer"
                    >
                      {copiedId === 'computed-sig' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedId === 'computed-sig' ? 'Copied' : 'Copy'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'webhooks' && (
            <div className="space-y-4">
              <p className="text-slate-600">
                All outbound webhooks use HTTPS <span className="font-mono">POST</span> with JSON payloads signed via <span className="font-mono">X-DHROON-SIGNATURE</span> and <span className="font-mono">X-DHROON-TIMESTAMP</span>. Failed deliveries retry automatically with backoff (<span className="font-mono tabular-nums">10s, 60s, 5m, 30m, 1h</span>).
              </p>

              {WEBHOOK_PAYLOADS.map((item) => {
                const jsonStr = JSON.stringify(item.payload, null, 2);
                const copyKey = `wh-${item.eventType}`;
                return (
                  <div key={item.eventType} className="border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
                      <div>
                        <span className="font-mono font-semibold text-slate-900">{item.eventType}</span>
                        <span className="text-slate-500 ml-2">— {item.trigger}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(copyKey, jsonStr)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 shrink-0 cursor-pointer"
                      >
                        {copiedId === copyKey ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedId === copyKey ? 'Copied' : 'Copy JSON'}</span>
                      </button>
                    </div>
                    <pre className="font-mono bg-slate-900 text-slate-100 p-3.5 overflow-x-auto leading-relaxed">
                      {jsonStr}
                    </pre>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
