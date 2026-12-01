# Dhroon PayLedger — External API Integration & Webhook Verification Guide

This guide covers how merchant storefronts, ERPs, billing software, and external platforms register an **External API Integration**, create idempotent invoices, submit payment proofs, poll canonical payment status, and verify inbound webhooks.

---

## 1. Registering an External Integration

From the Operations Console (**Devices & API -> Register External API Integration**) or via admin API (`POST /api/v1/admin/integrations`):

```json
{
  "businessId": "biz_xxxxxxxx",
  "name": "Dhroon Storefront",
  "webhookUrl": "https://merchant.example.com/webhooks/payledger"
}
```

**One-Time Credentials Returned (`201 Created`)**
- `apiKey`: `pl_live_...` (SHA-256 hashed at rest; shown once)
- `webhookSecret`: `whsec_...` (AES-256-GCM encrypted at rest; shown once)

> **Security & SSRF Protection**: Store `apiKey` and `webhookSecret` only in server-side environment secrets. Webhook URLs must use public `https://` (or `http://` in non-production) endpoints; loopback, private RFC1918 networks, and cloud metadata IPs (`169.254.169.254`) are blocked.

---

## 2. Authentication Header

All endpoints under `/api/v1/integrations/ext/*` require:
```http
X-Api-Key: pl_live_<your_secret_key>
Content-Type: application/json
```
API keys are strictly tenant-scoped to the registered `businessId`. Cross-tenant resource access attempts are blocked and logged as security alerts.

---

## 3. Invoice Creation (Idempotent & Server-Authoritative)

**Endpoint**: `POST /api/v1/integrations/ext/invoices`

Always supply minor currency units (e.g., `50000` paisa = `BDT 500.00`) and a unique `Idempotency-Key` header (or `idempotencyKey` field) so retries never create duplicate invoices:

```bash
curl -X POST https://payment.dhroon.xyz/api/v1/integrations/ext/invoices \
  -H "X-Api-Key: pl_live_..." \
  -H "Idempotency-Key: order-1042-attempt-1" \
  -H "Content-Type: application/json" \
  -d '{
    "businessRef": "ORDER-1042",
    "externalRef": "cust-checkout-1042",
    "customerRef": "CUST-889",
    "expectedAmountMinor": 50000,
    "currency": "BDT",
    "providerCode": "BKASH",
    "paymentChannel": "MFS_TRANSFER",
    "expiresInSeconds": 1800
  }'
```

**Supported `providerCode` values**: `BKASH`, `NAGAD`, `ROCKET`, `UPAY`, `BANK_TRANSFER`, `BANGLA_QR`.  
**Supported `paymentChannel` values**: `MFS_TRANSFER`, `BANK_TRANSFER`, `COD`.

---

## 4. Submitting a Customer Payment Attempt

**Endpoint**: `POST /api/v1/integrations/ext/invoices/:invoiceRef/attempts`

### Case A — Customer Provides Transaction ID (Auto-Verification Path)
```bash
curl -X POST https://payment.dhroon.xyz/api/v1/integrations/ext/invoices/PL-2026-XXXXXX/attempts \
  -H "X-Api-Key: pl_live_..." \
  -H "Content-Type: application/json" \
  -d '{
    "providerCode": "BKASH",
    "senderNumber": "01711223344",
    "submittedTxId": "BK882299AA",
    "submittedAmountMinor": 50000
  }'
```

The verification engine enforces **all** conditions before granting `SUCCESSFUL` / `PAID`:
1. Exact payment provider & verified active receiving account match
2. Exact normalized customer sender phone number match
3. Exact normalized `submittedTxId` match (if provided)
4. Exact full invoice amount match (partial payments are rejected)
5. Currency match & `INCOMING` credit transaction direction
6. Eligible unexpired invoice status
7. Cross-device duplicate & TxID replay protection
8. Fraud score below review threshold

### Case B — Customer Omits Transaction ID (Strict Manual Review Path)
```json
{
  "providerCode": "BKASH",
  "senderNumber": "01711223344",
  "submittedAmountMinor": 50000
}
```
Without `submittedTxId`, PayLedger **never** auto-approves on sender number and amount alone. The attempt enters `MANUAL_VERIFICATION_PENDING` (`payment_status: "REVIEW_REQUIRED"`) until an authorized reviewer confirms or rejects it.

---

## 5. Polling Invoice & Payment Status

**Endpoint**: `GET /api/v1/integrations/ext/invoices/:invoiceRef/status`

```json
{
  "id": "inv_...",
  "invoice_ref": "PL-2026-XXXXXX",
  "business_ref": "ORDER-1042",
  "expected_amount_minor": 50000,
  "currency": "BDT",
  "status": "PAID",
  "payment_status": "SUCCESSFUL",
  "paid_at": "2026-12-01T15:30:12.000Z",
  "expires_at": "2026-12-01T16:00:00.000Z",
  "settled_transaction_id": "tx_..."
}
```

### Canonical `payment_status` Values
| Status | Meaning |
| :--- | :--- |
| `PENDING_VERIFICATION` | Awaiting incoming SMS match or valid verification evidence |
| `REVIEW_REQUIRED` | Missing TxID, discrepancy, overpayment, or fraud review required |
| `SUCCESSFUL` | Verified by backend engine or authorized manual confirmation |
| `REJECTED` | Rejected by policy (underpayment/expired/cancelled/outgoing tx) |
| `DUPLICATE` | Blocked replay TxID or duplicate payment attempt |

Additional Integration Endpoints:
- `GET /api/v1/integrations/ext/invoices/:invoiceRef` — Full invoice + attempts
- `GET /api/v1/integrations/ext/transactions/:txId` — Lookup ingested transaction by ID or external TxID
- `PUT /api/v1/integrations/ext/webhook` — Update webhook URL & subscribed event types
- `POST /api/v1/integrations/ext/webhook/rotate-secret` — Zero-downtime webhook secret rotation
- `GET /api/v1/integrations/ext/webhooks/deliveries` — Recent outbound webhook delivery attempts

---

## 6. Verifying Outbound Webhooks (`X-DHROON-SIGNATURE` & `X-DHROON-TIMESTAMP`)

Every webhook `POST` request sends:
- `X-DHROON-SIGNATURE`: Lowercase hex `HMAC-SHA256(webhookSecret, "${timestamp}.${rawBody}")`
- `X-DHROON-TIMESTAMP`: Unix epoch **seconds** (must be within `±300` seconds)
- `X-DHROON-EVENT-ID`: Idempotency event ID (deduplicate on your server)
- `X-DHROON-EVENT-TYPE`: `invoice.paid` | `payment.manual_pending` | `invoice.rejected` | `invoice.expired`
- Legacy aliases (`X-PayLedger-Signature`, `X-PayLedger-Timestamp`, `X-PayLedger-Event-Id`, `X-PayLedger-Event-Type`) are also included.

### Available Webhook Payloads
- **`invoice.paid`**: Triggered on automatic SMS settlement or authorized manual confirmation.
- **`payment.manual_pending`**: Triggered when customer omits TxID or discrepancy enters manual review.
- **`invoice.rejected`**: Triggered when an invoice or manual review is rejected.
- **`invoice.expired`**: Triggered when an unpaid invoice expires.

### Node.js / Express Signature Verification Example
```ts
import crypto from 'node:crypto';

export function verifyDhroonWebhook(
  rawBody: string,
  signatureHeader: string,
  timestampHeader: string,
  webhookSecret: string
): boolean {
  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp) || !signatureHeader) return false;

  // Reject replay timestamps older than 5 minutes
  const ageSec = Math.abs(Math.floor(Date.now() / 1000) - timestamp);
  if (ageSec > 300) return false;

  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  const a = Buffer.from(signatureHeader.trim().toLowerCase(), 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

