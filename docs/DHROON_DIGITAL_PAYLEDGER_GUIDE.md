# Developer Integration Guide: Connecting Full-Stack TypeScript Storefront (`dhroon-digital`) to Dhroon PayLedger

This guide is written for the developer maintaining the **dhroon-digital** storefront (**React 19 + TypeScript + Vite + Tailwind CSS v4** frontend, **Node.js 22 + Express + `tsx`** backend with disk JSON state storage, deployed via **Docker Compose + Nginx**).

It connects the **`Direct Merchant API (MFS / Card)`** checkout option (`DIRECT_MERCHANT`) to the live **Dhroon PayLedger** server (`https://payment.dhroon.xyz`) so orders are only confirmed and software licenses are only issued after **real server-verified MFS SMS payment confirmation**.

> **Important Deployment Safety Rule**: Never delete or recreate the `dhroon_digital_data` Docker volume, and never run `docker compose down -v`. Always rebuild using `docker compose up -d --build` inside `/docker/dhroon-digital`.

---

## 1. Prerequisites in Dhroon PayLedger (`https://payment.dhroon.xyz`)

Before writing code, complete these in the PayLedger Admin Dashboard:

1. **Shops & Numbers**: Ensure the shop has active, `VERIFIED` receiving numbers (e.g., `BKASH`, `NAGAD`, `ROCKET`, `UPAY`).
2. **Android Phones & API -> Paired Android Phones**: Ensure at least one Android SMS reader phone is `ACTIVE` (approved) and `Online`.
3. **Android Phones & API -> Connect Website or App (API)**:
   - Select the Shop.
   - Enter Website Name (e.g. `Dhroon Digital`).
   - Enter Webhook URL: `https://dhroon.digital/api/v1/webhooks/payledger`
   - Click **Create API Key** and copy both one-time secrets:
     - `PAYLEDGER_API_KEY` (`pl_live_...`)
     - `PAYLEDGER_WEBHOOK_SECRET` (`whsec_...`)

---

## 2. Environment Variables & Docker Compose Setup

### A. `/docker/dhroon-digital/.env`
Append these variables without removing any existing values:

```env
PAYLEDGER_BASE_URL=https://payment.dhroon.xyz
PAYLEDGER_API_KEY=pl_live_YOUR_API_KEY
PAYLEDGER_WEBHOOK_SECRET=whsec_YOUR_WEBHOOK_SECRET
```

### B. `/docker/dhroon-digital/docker-compose.yml`
Pass the three variables into the `dhroon-digital` service `environment:` block:

```yaml
    environment:
      NODE_ENV: production
      PRIMARY_DOMAIN: "dhroon.digital"
      SUPER_ADMIN_DOMAIN: "superadmin.dhroon.digital"
      SUPER_ADMIN_PASSCODE: "${SUPER_ADMIN_PASSCODE:-}"
      SESSION_SECRET: "${SESSION_SECRET:-}"
      CORS_ALLOWED_ORIGINS: "${CORS_ALLOWED_ORIGINS:-}"
      ENABLE_DEMO_PERSONAS: "${ENABLE_DEMO_PERSONAS:-false}"
      PAYLEDGER_BASE_URL: "${PAYLEDGER_BASE_URL:-https://payment.dhroon.xyz}"
      PAYLEDGER_API_KEY: "${PAYLEDGER_API_KEY:-}"
      PAYLEDGER_WEBHOOK_SECRET: "${PAYLEDGER_WEBHOOK_SECRET:-}"
```

> **Security**: Never expose `PAYLEDGER_API_KEY` or `PAYLEDGER_WEBHOOK_SECRET` in `VITE_*` variables or React frontend code. All PayLedger calls must happen strictly from the Node.js Express backend.

---

## 3. Payment & Verification Flow

1. Customer selects **Direct Merchant API (MFS / Card)** + MFS wallet (`BKASH`, `NAGAD`, `ROCKET`, or `UPAY`) in `CheckoutDrawer.tsx` and clicks **Complete Order**.
2. `POST /api/v1/orders` in `dhroon-digital`:
   - Computes `totalUsd` (with coupon & tax) and converts to BDT (`convertUsdAmount(totalUsd, 'BDT')`), then converts to minor units (`Math.round(bdtTotal * 100)` paisa).
   - Creates the order in `dhroon-digital` with `status: 'PENDING_VERIFICATION'` (**do NOT call `provisionEntitlementsForOrder` yet**).
   - Calls PayLedger `POST /api/v1/integrations/ext/invoices` with `idempotencyKey`.
   - Saves `invoice.invoice_ref` in `order.bankReference` and returns `payledger` instructions (`invoiceRef`, `receivingNumber`, `amountBdt`, `expiresAt`) to the frontend.
3. Customer sends the exact Taka amount to `receivingNumber`, enters their **Sender Mobile Number** and **TrxID**, and submits:
   - Frontend calls `POST /api/v1/orders/:orderId/payledger-submit`.
   - Backend forwards proof to PayLedger `POST /api/v1/integrations/ext/invoices/:invoiceRef/attempts`.
   - If the SMS already synced from the Android phone and matches all checks, PayLedger returns `status: "PAID"` immediately -> `dhroon-digital` marks `order.status = 'CONFIRMED'` and calls `provisionEntitlementsForOrder(...)`.
4. If the SMS arrives a few seconds/minutes later:
   - PayLedger dispatches `POST https://dhroon.digital/api/v1/webhooks/payledger` (`eventType: "invoice.paid"`) signed with HMAC-SHA256.
   - `dhroon-digital` verifies the HMAC signature against `req.rawBody`, marks the order `CONFIRMED`, issues licenses via `provisionEntitlementsForOrder(...)`, and calls `saveState(state)`.
   - Frontend can also poll `GET /api/v1/orders/:orderId/payledger-status` every 5 seconds while waiting.

---

## 4. Backend Code Changes (`/docker/dhroon-digital`)

### Step 4.1: Preserve Raw Request Body in `server.ts`
Webhook HMAC verification requires the exact raw JSON bytes. Update `express.json(...)` in `/docker/dhroon-digital/server.ts`:

```ts
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );
```

### Step 4.2: Create `/docker/dhroon-digital/server/services/payledgerClient.ts`

```ts
import crypto from 'node:crypto';

const BASE_URL = (process.env.PAYLEDGER_BASE_URL || 'https://payment.dhroon.xyz').replace(/\/+$/, '');
const API_KEY = process.env.PAYLEDGER_API_KEY || '';
const WEBHOOK_SECRET = process.env.PAYLEDGER_WEBHOOK_SECRET || '';

export type MfsProviderCode = 'BKASH' | 'NAGAD' | 'ROCKET' | 'UPAY';

function getHeaders(extra: Record<string, string> = {}): Record<string, string> {
  if (!API_KEY) {
    throw new Error('PAYLEDGER_API_KEY is not configured on the server.');
  }
  return {
    'Content-Type': 'application/json',
    'X-Api-Key': API_KEY,
    ...extra,
  };
}

export async function createPayLedgerInvoice(params: {
  businessRef: string;
  customerRef: string;
  amountBdt: number;
  providerCode: MfsProviderCode;
  idempotencyKey: string;
}) {
  const expectedAmountMinor = Math.round(params.amountBdt * 100);
  const res = await fetch(`${BASE_URL}/api/v1/integrations/ext/invoices`, {
    method: 'POST',
    headers: getHeaders({ 'Idempotency-Key': params.idempotencyKey }),
    body: JSON.stringify({
      businessRef: params.businessRef,
      customerRef: params.customerRef,
      expectedAmountMinor,
      currency: 'BDT',
      providerCode: params.providerCode,
      paymentChannel: 'MFS_TRANSFER',
      idempotencyKey: params.idempotencyKey,
      expiresInSeconds: 1800,
    }),
  });

  const data = (await res.json()) as {
    invoice?: {
      id: string;
      invoice_ref: string;
      expected_amount_minor: number;
      currency: string;
      payment_instructions_json: string;
      expires_at: string;
    };
    message?: string;
  };

  if (!res.ok || !data.invoice) {
    throw new Error(data.message || `PayLedger invoice creation failed (HTTP ${res.status})`);
  }

  const instructions = JSON.parse(data.invoice.payment_instructions_json || '{}') as {
    receivingAccountNumber?: string | null;
    receivingAccountHolder?: string | null;
    receivingAccountType?: string | null;
  };

  return {
    invoiceRef: data.invoice.invoice_ref,
    providerCode: params.providerCode,
    amountBdt: data.invoice.expected_amount_minor / 100,
    receivingNumber: instructions.receivingAccountNumber ?? null,
    accountHolder: instructions.receivingAccountHolder ?? null,
    accountType: instructions.receivingAccountType ?? null,
    expiresAt: data.invoice.expires_at,
  };
}

export async function submitPayLedgerAttempt(params: {
  invoiceRef: string;
  providerCode: string;
  senderNumber: string;
  submittedTxId?: string | null;
}) {
  const res = await fetch(
    `${BASE_URL}/api/v1/integrations/ext/invoices/${encodeURIComponent(params.invoiceRef)}/attempts`,
    {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        providerCode: params.providerCode.toUpperCase(),
        senderNumber: params.senderNumber.trim(),
        submittedTxId: params.submittedTxId?.trim() || null,
      }),
    },
  );

  const data = (await res.json()) as {
    verificationOutcome?: string;
    reason?: string;
    invoice?: { status: string; payment_status: string; settled_transaction_id?: string | null };
    message?: string;
  };

  if (!res.ok) {
    throw new Error(data.message || `PayLedger verification submission failed (HTTP ${res.status})`);
  }
  return data;
}

export async function getPayLedgerInvoiceStatus(invoiceRef: string) {
  const res = await fetch(
    `${BASE_URL}/api/v1/integrations/ext/invoices/${encodeURIComponent(invoiceRef)}/status`,
    { headers: getHeaders() },
  );
  const data = (await res.json()) as {
    invoice_ref?: string;
    status?: string;
    payment_status?: string;
    paid_at?: string | null;
    settled_transaction_id?: string | null;
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.message || `Status check failed (HTTP ${res.status})`);
  }
  return data;
}

export function verifyPayLedgerWebhookSignature(
  rawBody: string,
  headers: Record<string, string | string[] | undefined>,
): boolean {
  if (!WEBHOOK_SECRET) return false;

  const dhroonSig = String(headers['x-dhroon-signature'] || '').trim().toLowerCase();
  const dhroonTs = String(headers['x-dhroon-timestamp'] || '').trim();
  const legacyHeader = String(headers['x-payledger-signature'] || '').trim();

  let timestampStr = dhroonTs;
  let signatureHex = dhroonSig;

  if (!signatureHex && legacyHeader.includes('t=') && legacyHeader.includes('v1=')) {
    const parsed = Object.fromEntries(legacyHeader.split(',').map((p) => p.trim().split('=')));
    timestampStr = parsed.t || '';
    signatureHex = (parsed.v1 || '').toLowerCase();
  }

  const tsSec = Number(timestampStr);
  if (!Number.isFinite(tsSec) || !signatureHex) return false;

  // Reject timestamps outside 5-minute replay window
  if (Math.abs(Math.floor(Date.now() / 1000) - tsSec) > 300) {
    return false;
  }

  const expectedHex = crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(`${tsSec}.${rawBody}`, 'utf8')
    .digest('hex');

  const sigBuf = Buffer.from(signatureHex, 'hex');
  const expBuf = Buffer.from(expectedHex, 'hex');
  return sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
}
```

### Step 4.3: Wire `DIRECT_MERCHANT` & Webhook in `/docker/dhroon-digital/server/routes/portalRoutes.ts`

1. Import the helper at the top of `portalRoutes.ts`:
```ts
import type { Request } from 'express';
import {
  createPayLedgerInvoice,
  getPayLedgerInvoiceStatus,
  submitPayLedgerAttempt,
  verifyPayLedgerWebhookSignature,
  type MfsProviderCode,
} from '../services/payledgerClient';
```

2. Change `portalRoutes.post('/api/v1/orders', requireAuth, async (req: AuthedRequest, res) => {` (make it `async`) and update the `DIRECT_MERCHANT` handling:
- Read `mfsProvider` from `req.body` (`'BKASH' | 'NAGAD' | 'ROCKET' | 'UPAY'`, default `'BKASH'`).
- Set `const isManual = paymentMethod === 'MANUAL_BANK';`
- Set `const isDirectMerchant = paymentMethod === 'DIRECT_MERCHANT';`
- Set `const awaitsVerification = isManual || isDirectMerchant;`
- Set `order.status = awaitsVerification ? 'PENDING_VERIFICATION' : 'CONFIRMED';`
- Only call `provisionEntitlementsForOrder(order, user.fullName)` when `!awaitsVerification`.
- When `isDirectMerchant` is true (before `state.orders.unshift(order)` and `saveState(state)`):

```ts
  let payledgerInfo: Awaited<ReturnType<typeof createPayLedgerInvoice>> | null = null;
  if (isDirectMerchant) {
    const rawProv = String((req.body as { mfsProvider?: string }).mfsProvider || 'BKASH').toUpperCase();
    const providerCode: MfsProviderCode = (['BKASH', 'NAGAD', 'ROCKET', 'UPAY'].includes(rawProv)
      ? rawProv
      : 'BKASH') as MfsProviderCode;

    const bdtTotal = convertUsdAmount(totalUsd, 'BDT');
    try {
      payledgerInfo = await createPayLedgerInvoice({
        businessRef: order.orderNumber,
        customerRef: user.id,
        amountBdt: bdtTotal,
        providerCode,
        idempotencyKey: idem,
      });
      order.bankReference = payledgerInfo.invoiceRef;
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to initiate PayLedger payment.',
      });
      return;
    }
  }
```
And return `payledger: payledgerInfo` in `res.status(201).json({ ... })`.

3. Add these three routes to `portalRoutes.ts`:

```ts
// Submit customer Sender Number & TrxID to PayLedger
portalRoutes.post('/api/v1/orders/:orderId/payledger-submit', requireAuth, async (req: AuthedRequest, res) => {
  const state = getState();
  const user = state.users.find((u) => u.id === req.auth!.userId);
  const order = state.orders.find((o) => o.id === req.params.orderId && o.accountId === req.auth!.userId);
  if (!user || !order || order.paymentMethod !== 'DIRECT_MERCHANT' || !order.bankReference) {
    res.status(404).json({ error: 'PayLedger order not found.' });
    return;
  }
  if (order.status === 'CONFIRMED') {
    const existingLicenses = state.licenses.filter((l) => l.subscriptionId.startsWith(`sub_${order.id}_`));
    res.json({ order, licenses: existingLicenses, licenseKey: existingLicenses[0]?.readableLicenseId ?? null });
    return;
  }

  const { providerCode = 'BKASH', senderNumber, submittedTxId } = req.body as {
    providerCode?: string;
    senderNumber?: string;
    submittedTxId?: string;
  };
  if (!senderNumber || senderNumber.trim().length < 6) {
    res.status(400).json({ error: 'Valid sender mobile number is required.' });
    return;
  }

  try {
    const plResult = await submitPayLedgerAttempt({
      invoiceRef: order.bankReference,
      providerCode,
      senderNumber,
      submittedTxId,
    });

    let issuedLicenses: ReturnType<typeof provisionEntitlementsForOrder> = [];
    if (plResult.invoice?.status === 'PAID' && order.status === 'PENDING_VERIFICATION') {
      order.status = 'CONFIRMED';
      order.verifiedAt = new Date().toISOString();
      order.verifiedBy = `PayLedger (${providerCode.toUpperCase()} Auto-Verified)`;
      issuedLicenses = provisionEntitlementsForOrder(order, user.fullName);
      appendAuditLog(state, {
        actorId: user.id,
        actorName: user.fullName,
        actorRole: user.role,
        action: 'PAYLEDGER_PAYMENT_CONFIRMED',
        targetType: 'ORDER',
        targetId: order.id,
        summary: `Order ${order.orderNumber} auto-verified via PayLedger (${order.bankReference}).`,
      });
      saveState(state);
    }

    res.json({
      order,
      licenses: issuedLicenses,
      licenseKey: issuedLicenses[0]?.readableLicenseId ?? null,
      verificationOutcome: plResult.verificationOutcome,
      paymentStatus: plResult.invoice?.payment_status ?? null,
      reason: plResult.reason ?? null,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Verification submission failed.' });
  }
});

// Poll PayLedger status (fallback if SMS arrives after form submission)
portalRoutes.get('/api/v1/orders/:orderId/payledger-status', requireAuth, async (req: AuthedRequest, res) => {
  const state = getState();
  const user = state.users.find((u) => u.id === req.auth!.userId);
  const order = state.orders.find((o) => o.id === req.params.orderId && o.accountId === req.auth!.userId);
  if (!user || !order || !order.bankReference) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }

  if (order.status === 'CONFIRMED') {
    const existingLicenses = state.licenses.filter((l) => l.subscriptionId.startsWith(`sub_${order.id}_`));
    res.json({ order, licenses: existingLicenses, licenseKey: existingLicenses[0]?.readableLicenseId ?? null });
    return;
  }

  try {
    const plStatus = await getPayLedgerInvoiceStatus(order.bankReference);
    let issuedLicenses: ReturnType<typeof provisionEntitlementsForOrder> = [];
    if (plStatus.status === 'PAID' && order.status === 'PENDING_VERIFICATION') {
      order.status = 'CONFIRMED';
      order.verifiedAt = plStatus.paid_at || new Date().toISOString();
      order.verifiedBy = 'PayLedger (Status Sync Confirmed)';
      issuedLicenses = provisionEntitlementsForOrder(order, user.fullName);
      saveState(state);
    } else if ((plStatus.status === 'REJECTED' || plStatus.status === 'EXPIRED') && order.status === 'PENDING_VERIFICATION') {
      order.status = 'FAILED';
      order.verifiedAt = new Date().toISOString();
      order.verifiedBy = `PayLedger (${plStatus.status})`;
      saveState(state);
    }

    res.json({
      order,
      licenses: issuedLicenses,
      licenseKey: issuedLicenses[0]?.readableLicenseId ?? null,
      payledgerStatus: plStatus.status,
      paymentStatus: plStatus.payment_status,
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to fetch status.' });
  }
});

// Inbound PayLedger Webhook Receiver
const processedWebhookEvents = new Set<string>();

portalRoutes.post('/api/v1/webhooks/payledger', (req: Request & { rawBody?: string }, res) => {
  const rawBody = req.rawBody ?? JSON.stringify(req.body);
  if (!verifyPayLedgerWebhookSignature(rawBody, req.headers)) {
    res.status(401).json({ error: 'Invalid webhook signature.' });
    return;
  }

  const event = JSON.parse(rawBody) as {
    eventId: string;
    eventType: 'invoice.paid' | 'payment.manual_pending' | 'invoice.rejected' | 'invoice.expired';
    data: { invoiceRef: string; externalTxId?: string; reason?: string };
  };

  if (event.eventId && processedWebhookEvents.has(event.eventId)) {
    res.json({ received: true, deduplicated: true });
    return;
  }

  const state = getState();
  const order = state.orders.find((o) => o.bankReference === event.data?.invoiceRef);
  if (order && order.status === 'PENDING_VERIFICATION') {
    if (event.eventType === 'invoice.paid') {
      order.status = 'CONFIRMED';
      order.verifiedAt = new Date().toISOString();
      order.verifiedBy = `PayLedger Webhook (TxID: ${event.data.externalTxId || 'Verified'})`;
      provisionEntitlementsForOrder(order, 'PayLedger Webhook');
      appendAuditLog(state, {
        actorId: 'payledger_webhook',
        actorName: 'PayLedger Webhook',
        actorRole: 'SYSTEM',
        action: 'PAYLEDGER_WEBHOOK_PAID',
        targetType: 'ORDER',
        targetId: order.id,
        summary: `Order ${order.orderNumber} confirmed via PayLedger webhook (${event.data.invoiceRef}).`,
      });
      saveState(state);
    } else if (event.eventType === 'invoice.rejected' || event.eventType === 'invoice.expired') {
      order.status = 'FAILED';
      order.verifiedAt = new Date().toISOString();
      order.verifiedBy = `PayLedger (${event.eventType})`;
      saveState(state);
    }
  }

  if (event.eventId) {
    processedWebhookEvents.add(event.eventId);
  }
  res.json({ received: true });
});
```

---

## 5. Frontend Code Changes (`/docker/dhroon-digital/src`)

### Step 5.1: Update `CheckoutDrawer.tsx`
1. Add MFS wallet selector (`BKASH` | `NAGAD` | `ROCKET` | `UPAY`) when `paymentMethod === 'DIRECT_MERCHANT'`.
2. When `handleCheckout` receives `res.payledger`, display a second step inside `CheckoutDrawer` (do not close the drawer yet) showing:
   - **Receiving Number**: `res.payledger.receivingNumber` (with Copy button)
   - **Exact Amount**: `৳${res.payledger.amountBdt} BDT`
   - **Sender Mobile Number** input (e.g. `017XXXXXXXX`)
   - **Transaction ID (TrxID)** input (e.g. `8N2A3B4C5D`)
   - **Verify & Activate License** button -> calls `POST /api/v1/orders/${order.id}/payledger-submit`
   - Optional **Check Payment Status** button / 5s auto-poll -> calls `GET /api/v1/orders/${order.id}/payledger-status`

### Step 5.2: Update `PublicWebsite.tsx` (`handleCheckout`)
- Pass `mfsProvider` when `paymentMethod === 'DIRECT_MERCHANT'`.
- If `res.payledger` is returned:
  - Keep `CheckoutDrawer` open in Step 2 (MFS verification state), clear the cart (`onClearCart()`), and show the receiving number + TrxID form.
  - Only call `onOrderSuccess(..., issuedKeys)` once `payledger-submit` or `payledger-status` returns `order.status === 'CONFIRMED'` (or inform the user that payment is `PENDING_VERIFICATION` and licenses will unlock automatically when the SMS matches).

---

## 6. Safe Build, Deploy & Verification Checklist

1. Rebuild and restart **only** `dhroon-digital-web` (all data in `dhroon_digital_data` and all other containers stay untouched):
```bash
cd /docker/dhroon-digital && docker compose up -d --build
```
2. Verify container is healthy and env vars are loaded:
```bash
docker ps --filter name=dhroon-digital-web
```
3. **End-to-End Test**:
   - Add **MedFlow ClinicDesk** to cart, pick **Direct Merchant API (MFS / Card)** -> `BKASH`, click **Complete Order**.
   - Verify a `PENDING_VERIFICATION` order is created and a real `INV-...` invoice appears in `https://payment.dhroon.xyz` (**Payment Requests**).
   - Send the exact BDT amount to your bKash receiving number -> wait for Android phone SMS sync -> enter `Sender Number` + `TrxID`.
   - Confirm order transitions to `CONFIRMED`, license key is generated, and `auditLogs` records `PAYLEDGER_PAYMENT_CONFIRMED` (or `PAYLEDGER_WEBHOOK_PAID`).
