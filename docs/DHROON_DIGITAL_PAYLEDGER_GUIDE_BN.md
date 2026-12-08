# ডেভেলপার ইন্টিগ্রেশন গাইড (বাংলা): `dhroon-digital` ওয়েবসাইটে Dhroon PayLedger যুক্ত করা

এই গাইডটি আপনার **Full-Stack TypeScript** স্টোর ওয়েবসাইট **`dhroon-digital`** (**React 19 + TypeScript + Vite + Tailwind CSS v4** ফ্রন্টএন্ড, **Node.js 22 + Express + `tsx`** ব্যাকএন্ড, ডিস্ক JSON স্টেট স্টোরেজ, **Docker Compose + Nginx**) কে লাইভ **Dhroon PayLedger** সার্ভার (`https://payment.dhroon.xyz`)-এর সাথে যুক্ত করার জন্য তৈরি করা হয়েছে।

এটি সেটআপ করলে `Direct Merchant API (MFS / Card)` (`DIRECT_MERCHANT`) সিলেক্ট করে অর্ডার দিলে সরাসরি কনফার্ম না হয়ে **আসল bKash / Nagad / Rocket / Upay SMS পেমেন্ট ভেরিফিকেশনের পর** অর্ডার কনফার্ম হবে এবং সফটওয়্যার লাইসেন্স ইস্যু হবে।

> **সতর্কতা (ডেটা নিরাপত্তা):** কখনো `dhroon_digital_data` ভলিউম ডিলিট করবেন না এবং `docker compose down -v` চালাবেন না। সবসময় শুধু `/docker/dhroon-digital` ফোল্ডারে `docker compose up -d --build` দিয়ে রিবিল্ড করবেন।

---

## ১. কাজ শুরুর আগে PayLedger ড্যাশবোর্ডে প্রস্তুতি (`https://payment.dhroon.xyz`)

কোড লেখার আগে PayLedger অ্যাডমিন প্যানেলে নিচের ৩টি কাজ সম্পন্ন করুন:

1. **Shops & Numbers:** আপনার ব্যবহৃত Shop-এর জন্য আপনার `BKASH`, `NAGAD`, `ROCKET` বা `UPAY` Receiving Number যোগ করা ও `Verified` অবস্থায় আছে কিনা দেখুন।
2. **Android Phones & API → Paired Android Phones:** কমপক্ষে ১টি Android ফোন `Active (Approved)` ও `Online` থাকতে হবে।
3. **Android Phones & API → Connect Website or App (API):**
   - Shop সিলেক্ট করুন।
   - Website Name দিন (যেমন: `Dhroon Digital`)।
   - **Webhook URL** দিন: `https://dhroon.digital/api/v1/webhooks/payledger`
   - **Create API Key** ক্লিক করে নিচের ২টি সিক্রেট সাথে সাথে কপি করে রাখুন (নিরাপত্তার জন্য এগুলো একবারই দেখায়):
     - `PAYLEDGER_API_KEY` (`pl_live_...`)
     - `PAYLEDGER_WEBHOOK_SECRET` (`whsec_...`)

---

## ২. সার্ভার `.env` ও `docker-compose.yml` সেটআপ

### ক) `/docker/dhroon-digital/.env`
পুরনো কোনো লাইন না মুছে নিচের ৩টি ভ্যারিয়েবল যোগ করুন:

```env
PAYLEDGER_BASE_URL=https://payment.dhroon.xyz
PAYLEDGER_API_KEY=pl_live_আপনার_এপিআই_কি
PAYLEDGER_WEBHOOK_SECRET=whsec_আপনার_ওয়েবহুক_সিক্রেট
```

### খ) `/docker/dhroon-digital/docker-compose.yml`
`dhroon-digital` সার্ভিসের `environment:` অংশে এই ৩টি লাইন যোগ করুন:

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

> **নিরাপত্তা নির্দেশনা:** কখনো `VITE_*` ভ্যারিয়েবল বা React ফ্রন্টএন্ড কোডে `PAYLEDGER_API_KEY` বা `PAYLEDGER_WEBHOOK_SECRET` রাখবেন না। PayLedger-এর সাথে সব API যোগাযোগ শুধু Node.js ব্যাকএন্ড থেকেই করতে হবে।

---

## ৩. পুরো পেমেন্ট ফ্লো যেভাবে কাজ করবে

1. কাস্টমার চেকআউটে **Direct Merchant API (MFS / Card)** এবং ওয়ালেট (`BKASH` / `NAGAD` / `ROCKET` / `UPAY`) সিলেক্ট করে **Complete Order** ক্লিক করবে।
2. `dhroon-digital`-এর `POST /api/v1/orders` রুট:
   - ডিসকাউন্ট ও ট্যাক্স হিসাব করে মোট ডলার (`totalUsd`) কে টাকায় (`convertUsdAmount(totalUsd, 'BDT')`) রূপান্তর করে পয়সায় (`Math.round(bdtTotal * 100)`) হিসাব করবে।
   - অর্ডারটি প্রথমে `status: 'PENDING_VERIFICATION'` হিসেবে সেভ করবে (**এখনই `provisionEntitlementsForOrder` কল করে লাইসেন্স ইস্যু করবে না**)।
   - PayLedger-এর `POST /api/v1/integrations/ext/invoices`-এ কল করে ইনভয়েস তৈরি করবে।
   - পাওয়া `invoice.invoice_ref` অর্ডারের `order.bankReference`-এ সেভ করে ফ্রন্টএন্ডে `payledger` তথ্য (`invoiceRef`, `receivingNumber`, `amountBdt`, `expiresAt`) পাঠাবে।
3. কাস্টমার ওই Receiving Number-এ নির্ধারিত টাকা পাঠিয়ে নিজের **Sender Mobile Number** এবং **TrxID** দিয়ে সাবমিট করবে:
   - ফ্রন্টএন্ড `POST /api/v1/orders/:orderId/payledger-submit` কল করবে।
   - ব্যাকএন্ড তা PayLedger-এর `POST /api/v1/integrations/ext/invoices/:invoiceRef/attempts`-এ পাঠাবে।
   - Android ফোন থেকে আসা SMS আগে থেকেই ম্যাচ হয়ে গেলে PayLedger সাথে সাথে `status: "PAID"` রিটার্ন করবে → `dhroon-digital` অর্ডার `CONFIRMED` করে `provisionEntitlementsForOrder(...)` দিয়ে লাইসেন্স অ্যাক্টিভ করে দেবে।
4. যদি SMS কয়েক সেকেন্ড বা মিনিট পরে আসে:
   - PayLedger নিজেই `POST https://dhroon.digital/api/v1/webhooks/payledger` (`eventType: "invoice.paid"`) কল পাঠাবে।
   - `dhroon-digital` HMAC সিগনেচার যাচাই করে অর্ডার `CONFIRMED` করবে, লাইসেন্স ইস্যু করবে এবং `saveState(state)` দিয়ে সেভ করবে।
   - পাশাপাশি ফ্রন্টএন্ড প্রতি ৫ সেকেন্ড পরপর `GET /api/v1/orders/:orderId/payledger-status` চেক করতে পারবে।

---

## ৪. ব্যাকএন্ড কোড পরিবর্তন (`/docker/dhroon-digital`)

### ধাপ ৪.১: `server.ts`-এ Webhook ভেরিফিকেশনের জন্য `rawBody` রাখা
Webhook-এর HMAC সিগনেচার যাচাই করতে আসল raw JSON বাইট প্রয়োজন। `/docker/dhroon-digital/server.ts`-এ `express.json(...)` অংশটি এভাবে আপডেট করুন:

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

### ধাপ ৪.২: নতুন সার্ভিস ফাইল `/docker/dhroon-digital/server/services/payledgerClient.ts` তৈরি করুন

```ts
import crypto from 'node:crypto';

const BASE_URL = (process.env.PAYLEDGER_BASE_URL || 'https://payment.dhroon.xyz').replace(/\/+$/, '');
const API_KEY = process.env.PAYLEDGER_API_KEY || '';
const WEBHOOK_SECRET = process.env.PAYLEDGER_WEBHOOK_SECRET || '';

export type MfsProviderCode = 'BKASH' | 'NAGAD' | 'ROCKET' | 'UPAY';

function getHeaders(extra: Record<string, string> = {}): Record<string, string> {
  if (!API_KEY) {
    throw new Error('সার্ভারে PAYLEDGER_API_KEY সেট করা নেই।');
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
    throw new Error(data.message || `PayLedger ইনভয়েস তৈরি ব্যর্থ (HTTP ${res.status})`);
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
    throw new Error(data.message || `PayLedger ভেরিফিকেশন ব্যর্থ (HTTP ${res.status})`);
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
    throw new Error(data.message || `স্ট্যাটাস চেক ব্যর্থ (HTTP ${res.status})`);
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

  // ৫ মিনিটের বেশি পুরনো রিপ্লে রিকোয়েস্ট ব্লক করা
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

### ধাপ ৪.৩: `/docker/dhroon-digital/server/routes/portalRoutes.ts` আপডেট করুন

১. ফাইলের শুরুতে ইমপোর্ট যোগ করুন:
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

২. `portalRoutes.post('/api/v1/orders', requireAuth, async (req: AuthedRequest, res) => {` ফাংশনটিকে `async` করুন এবং `DIRECT_MERCHANT` হ্যান্ডলিং পরিবর্তন করুন:
- `const isManual = paymentMethod === 'MANUAL_BANK';`
- `const isDirectMerchant = paymentMethod === 'DIRECT_MERCHANT';`
- `const awaitsVerification = isManual || isDirectMerchant;`
- `order.status = awaitsVerification ? 'PENDING_VERIFICATION' : 'CONFIRMED';`
- শুধু `!awaitsVerification` হলে `provisionEntitlementsForOrder(order, user.fullName)` কল করবেন।
- `state.orders.unshift(order)`-এর আগে `isDirectMerchant` হলে নিচের কোডটি যোগ করুন:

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
        error: err instanceof Error ? err.message : 'PayLedger পেমেন্ট শুরু করা যায়নি।',
      });
      return;
    }
  }
```
এবং রেসপন্সে `payledger: payledgerInfo` রিটার্ন করুন।

৩. `portalRoutes.ts`-এ নিচের ৩টি নতুন রুট যোগ করুন:

```ts
// কাস্টমারের Sender Number ও TrxID সাবমিট করা
portalRoutes.post('/api/v1/orders/:orderId/payledger-submit', requireAuth, async (req: AuthedRequest, res) => {
  const state = getState();
  const user = state.users.find((u) => u.id === req.auth!.userId);
  const order = state.orders.find((o) => o.id === req.params.orderId && o.accountId === req.auth!.userId);
  if (!user || !order || order.paymentMethod !== 'DIRECT_MERCHANT' || !order.bankReference) {
    res.status(404).json({ error: 'অর্ডার বা PayLedger ইনভয়েস পাওয়া যায়নি।' });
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
    res.status(400).json({ error: 'সঠিক প্রেরকের মোবাইল নম্বর (Sender Number) দিন।' });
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
        summary: `অর্ডার ${order.orderNumber} PayLedger-এ অটো-ভেরিফাই হয়েছে (${order.bankReference})।`,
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
    res.status(400).json({ error: err instanceof Error ? err.message : 'ভেরিফিকেশন সাবমিট ব্যর্থ হয়েছে।' });
  }
});

// পেমেন্ট স্ট্যাটাস পোলিং রুট (SMS দেরিতে আসলে চেক করার জন্য)
portalRoutes.get('/api/v1/orders/:orderId/payledger-status', requireAuth, async (req: AuthedRequest, res) => {
  const state = getState();
  const user = state.users.find((u) => u.id === req.auth!.userId);
  const order = state.orders.find((o) => o.id === req.params.orderId && o.accountId === req.auth!.userId);
  if (!user || !order || !order.bankReference) {
    res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি।' });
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
    res.status(502).json({ error: err instanceof Error ? err.message : 'স্ট্যাটাস আনা যায়নি।' });
  }
});

// PayLedger Webhook রিসিভার (অটোমেটিক অর্ডার কনফার্ম)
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
        summary: `PayLedger ওয়েবহুকের মাধ্যমে অর্ডার ${order.orderNumber} কনফার্ম হয়েছে (${event.data.invoiceRef})।`,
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

## ৫. ফ্রন্টএন্ড কোড পরিবর্তন (`/docker/dhroon-digital/src`)

### ধাপ ৫.১: `CheckoutDrawer.tsx` আপডেট
1. ইউজার `DIRECT_MERCHANT` সিলেক্ট করলে MFS মাধ্যম (`BKASH` / `NAGAD` / `ROCKET` / `UPAY`) বাছাই করার অপশন দেখান।
2. `Complete Order` ক্লিকের পর সার্ভার থেকে `res.payledger` আসলে ড্রয়ার বন্ধ না করে ২য় ধাপে দেখান:
   - **টাকা পাঠানোর নম্বর:** `res.payledger.receivingNumber` (সাথে Copy বাটন)
   - **সঠিক পরিমাণ:** `৳${res.payledger.amountBdt} BDT`
   - **Sender Mobile Number** ইনপুট ফিল্ড (যেমন: `017XXXXXXXX`)
   - **Transaction ID (TrxID)** ইনপুট ফিল্ড (যেমন: `8N2A3B4C5D`)
   - **Verify & Activate License** বাটন → এটি `POST /api/v1/orders/${order.id}/payledger-submit` কল করবে।
   - সাথে একটি **Check Status** বাটন বা ৫ সেকেন্ড পরপর `GET /api/v1/orders/${order.id}/payledger-status` পোলিং রাখবেন।

### ধাপ ৫.২: `PublicWebsite.tsx` (`handleCheckout`) আপডেট
- `POST /api/v1/orders`-এ `mfsProvider` পাঠান।
- যদি রেসপন্সে `res.payledger` থাকে, তাহলে কার্ট খালি (`onClearCart()`) করে `payledger` স্টেট সেট করুন (এখনই `CONFIRMED` দেখাবেন না)।
- `payledger-submit` বা `payledger-status` যখন `order.status === 'CONFIRMED'` রিটার্ন করবে, তখনই `onOrderSuccess(..., issuedKeys)` কল করে ইউজারকে লাইসেন্স কী দেখান।

---

## ৬. নিরাপদ Docker রিবিল্ড ও টেস্ট চেকলিস্ট

১) শুধু `dhroon-digital-web` কন্টেইনারটি রিবিল্ড করুন (এতে `dhroon_digital_data` ও অন্য কোনো ওয়েবসাইটের ডেটা নষ্ট হবে না):
```bash
cd /docker/dhroon-digital && docker compose up -d --build
```

২) কন্টেইনার ঠিকমতো চালু হয়েছে কিনা দেখুন:
```bash
docker ps --filter name=dhroon-digital-web
```

৩) **এন্ড-টু-এন্ড টেস্ট করুন:**
- `MedFlow ClinicDesk` কার্টে নিয়ে **Direct Merchant API (MFS / Card)** → `BKASH` সিলেক্ট করে **Complete Order** ক্লিক করুন।
- দেখুন `https://payment.dhroon.xyz`-এর **Payment Requests** ট্যাবে `INV-...` ইনভয়েস তৈরি হয়েছে কিনা।
- আপনার bKash রিসিভিং নম্বরে সঠিক টাকা পাঠান → Android ফোন থেকে SMS Sync হলে Sender Number ও TrxID সাবমিট করুন।
- কনফার্ম করুন অর্ডার `CONFIRMED` হয়েছে, লাইসেন্স কী তৈরি হয়েছে এবং অডিট লগে এন্ট্রি এসেছে।
