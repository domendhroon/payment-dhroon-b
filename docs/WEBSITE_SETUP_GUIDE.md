# Dhroon PayLedger — Website Setup Guide (API Key & Webhook)

এই ডকুমেন্টে ধাপে ধাপে দেখানো হয়েছে কীভাবে আপনার নিজের ওয়েবসাইটে **Dhroon PayLedger (`https://payment.dhroon.xyz`)**-এর **API Key** এবং **Webhook Secret** যুক্ত করবেন।

> **গুরুত্বপূর্ণ সতর্কতা (Security Warning):**  
> আপনার `API Key` (`pl_live_...`) এবং `Webhook Secret` (`whsec_...`) **কখনোই** HTML, React, Vue বা ব্রাউজার JavaScript (Frontend)-এ লিখবেন না। এগুলো সবসময় শুধু আপনার ওয়েবসাইটের **সার্ভারের `.env` ফাইলে** (Backend) রাখবেন।
>
> আপনি যদি চ্যাট বা কোথাও লাইভ কী শেয়ার করে থাকেন, প্রোডাকশনে যাওয়ার আগে **Android Phones & API** ট্যাব থেকে নতুন ইন্টিগ্রেশন তৈরি করা বা `/api/v1/integrations/ext/webhook/rotate-secret` দিয়ে Webhook Secret রোটেট করা নিরাপদ।

---

## ধাপ ১: আপনার ওয়েবসাইটের `.env` ফাইলে Key ও Secret যোগ করুন

আপনার ওয়েবসাইটের ব্যাকএন্ড প্রজেক্টের রুট ফোল্ডারে `.env` ফাইলে নিচের লাইনগুলো যোগ করুন (আপনার ড্যাশবোর্ড থেকে পাওয়া আসল কী বসান):

```env
PAYLEDGER_BASE_URL="https://payment.dhroon.xyz"
PAYLEDGER_API_KEY="pl_live_YOUR_API_KEY"
PAYLEDGER_WEBHOOK_SECRET="whsec_YOUR_WEBHOOK_SECRET"
```

---

## ধাপ ২: কাস্টমার Checkout করলে Payment Request (Invoice) তৈরি করুন

যখন আপনার ওয়েবসাইটে কোনো কাস্টমার অর্ডার দেবে, তখন আপনার **ওয়েবসাইটের ব্যাকএন্ড** থেকে PayLedger-এ `POST /api/v1/integrations/ext/invoices` কল করে ইনভয়েস তৈরি করবেন।

- **Currency Minor Unit:** টাকাকে পয়সায় গুণ করে পাঠাতে হবে (`500` টাকা = `50000`)।
- **Header:** `X-Api-Key` এবং ডুপ্লিকেট অর্ডার আটকাতে `Idempotency-Key` পাঠান।

### Node.js / Express / Next.js Backend উদাহরণ

```ts
// POST /api/checkout (আপনার ওয়েবসাইটের ব্যাকএন্ড রাউট)
export async function createPayLedgerInvoice(order: {
  orderId: string;
  amountBdt: number;
  customerPhone: string;
  providerCode: 'BKASH' | 'NAGAD' | 'ROCKET' | 'UPAY';
}) {
  const response = await fetch(`${process.env.PAYLEDGER_BASE_URL}/api/v1/integrations/ext/invoices`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': process.env.PAYLEDGER_API_KEY!,
      'Idempotency-Key': `order-${order.orderId}`,
    },
    body: JSON.stringify({
      businessRef: order.orderId,
      customerRef: order.customerPhone,
      expectedAmountMinor: Math.round(order.amountBdt * 100), // যেমন 500 টাকা -> 50000
      currency: 'BDT',
      providerCode: order.providerCode,
      paymentChannel: 'MFS_TRANSFER',
      expiresInSeconds: 1800, // ৩০ মিনিট
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.message || 'Failed to create PayLedger invoice');
  }

  // এখানে invoice.invoice_ref (যেমন PL-2026-XXXXXX) ও পেমেন্টের তথ্য পাবেন
  return response.json();
}
```

### PHP / Laravel উদাহরণ

```php
<?php
$ch = curl_init($_ENV['PAYLEDGER_BASE_URL'] . '/api/v1/integrations/ext/invoices');
$payload = json_encode([
    'businessRef' => 'ORDER-1042',
    'customerRef' => '01711223344',
    'expectedAmountMinor' => 50000, // 500 BDT = 50000 paisa
    'currency' => 'BDT',
    'providerCode' => 'BKASH',
    'paymentChannel' => 'MFS_TRANSFER',
    'expiresInSeconds' => 1800,
]);

curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
        'Content-Type: application/json',
        'X-Api-Key: ' . $_ENV['PAYLEDGER_API_KEY'],
        'Idempotency-Key: order-1042',
    ],
    CURLOPT_POSTFIELDS => $payload,
]);

$response = json_decode(curl_exec($ch), true);
curl_close($ch);
```

---

## ধাপ ৩: কাস্টমার পেমেন্ট করলে Sender Number ও TxID জমা দিন

কাস্টমার আপনার বিকাশ/নগদ/রকেট নম্বরে টাকা পাঠানোর পর ওয়েবসাইটের ফর্মে নিজের মোবাইল নম্বর ও **Transaction ID (TxID)** দিলে, আপনার ব্যাকএন্ড থেকে PayLedger-এ সাবমিট করুন:

- **Endpoint:** `POST https://payment.dhroon.xyz/api/v1/integrations/ext/invoices/{invoiceRef}/attempts`

```ts
export async function submitCustomerPayment(params: {
  invoiceRef: string;
  providerCode: 'BKASH' | 'NAGAD' | 'ROCKET' | 'UPAY';
  senderNumber: string;
  submittedTxId?: string;
  amountBdt: number;
}) {
  const response = await fetch(
    `${process.env.PAYLEDGER_BASE_URL}/api/v1/integrations/ext/invoices/${encodeURIComponent(params.invoiceRef)}/attempts`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': process.env.PAYLEDGER_API_KEY!,
      },
      body: JSON.stringify({
        providerCode: params.providerCode,
        senderNumber: params.senderNumber,
        submittedTxId: params.submittedTxId || null,
        submittedAmountMinor: Math.round(params.amountBdt * 100),
      }),
    }
  );

  return response.json();
}
```

- কাস্টমার **সঠিক TxID, সঠিক টাকা এবং সঠিক নম্বর** দিলে এবং Android ফোনে SMS এলে সিস্টেম অটোমেটিক `PAID` করে দেবে।
- **TxID ছাড়া** সাবমিট করলে সিস্টেম নিজে থেকে `PAID` করবে না—ড্যাশবোর্ডের **Needs Review** কিউতে যাবে এবং অ্যাডমিন কনফার্ম করার পর ওয়েবসাইটে Webhook পাঠাবে।

---

## ধাপ ৪: Webhook URL যোগ করে পেমেন্ট কনফার্মেশন রিসিভ করুন

পেমেন্ট `PAID` বা `REJECTED` হলে PayLedger আপনার ওয়েবসাইটের Webhook URL-এ স্বয়ংক্রিয়ভাবে `POST` রিকোয়েস্ট পাঠাবে।

### ৪.১ Webhook-এ আসা Headers ও Event Types
প্রতিটি রিকোয়েস্টে নিচের হেডার থাকে:
- `X-DHROON-SIGNATURE`: `HMAC-SHA256(PAYLEDGER_WEBHOOK_SECRET, "${timestamp}.${rawBody}")`
- `X-DHROON-TIMESTAMP`: Unix seconds (যেমন `1764608000`)
- `X-DHROON-EVENT-ID`: প্রতিটি ইভেন্টের ইউনিক আইডি (ডুপ্লিকেট রোধ করতে চেক করুন)
- `X-DHROON-EVENT-TYPE`:
  - `invoice.paid` — পেমেন্ট সফল হয়েছে (অর্ডার কনফার্ম করুন)
  - `payment.manual_pending` — ম্যানুয়াল রিভিউ দরকার
  - `invoice.rejected` — পেমেন্ট বাতিল/রিজেক্ট হয়েছে
  - `invoice.expired` — ইনভয়েসের সময় শেষ হয়ে গেছে

### ৪.২ Node.js / Express Webhook Handler (Signature যাচাইসহ)

> **মনে রাখবেন:** Signature যাচাই করার জন্য `JSON.stringify(req.body)` নয়, অবশ্যই আসল **raw request body** (`req.rawBody` বা `express.raw({ type: 'application/json' })`) ব্যবহার করতে হবে।

```ts
import crypto from 'node:crypto';
import express from 'express';

const app = express();
const processedEvents = new Set<string>(); // প্রোডাকশনে Database-এ সেভ করুন

app.post(
  '/webhooks/payledger',
  express.raw({ type: 'application/json' }),
  (req, res) => {
    const rawBody = req.body.toString('utf8');
    const signature = String(req.header('X-DHROON-SIGNATURE') || '').trim().toLowerCase();
    const timestamp = Number(req.header('X-DHROON-TIMESTAMP') || '');
    const eventId = String(req.header('X-DHROON-EVENT-ID') || '');
    const secret = process.env.PAYLEDGER_WEBHOOK_SECRET!;

    // ১) Timestamp ৫ মিনিটের (300s) বেশি পুরোনো হলে রিজেক্ট করুন
    if (!Number.isFinite(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
      return res.status(401).send('Invalid or expired timestamp');
    }

    // ২) HMAC-SHA256 Signature যাচাই করুন
    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');

    const sigBuf = Buffer.from(signature, 'hex');
    const expectedBuf = Buffer.from(expectedSig, 'hex');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return res.status(401).send('Invalid webhook signature');
    }

    // ৩) একই Event বারবার প্রসেস হওয়া আটকান (Idempotency)
    if (eventId && processedEvents.has(eventId)) {
      return res.status(200).json({ received: true, duplicate: true });
    }
    if (eventId) processedEvents.add(eventId);

    const payload = JSON.parse(rawBody);

    // ৪) Event অনুযায়ী আপনার ওয়েবসাইটের অর্ডার আপডেট করুন
    if (payload.eventType === 'invoice.paid') {
      const orderRef = payload.data.businessRef; // যেমন: ORDER-1042
      // এখানে আপনার ডাটাবেজে orderRef অর্ডারটিকে PAID মার্ক করুন
      console.log('Order paid:', orderRef, payload.data.expectedAmountMinor);
    } else if (payload.eventType === 'invoice.rejected') {
      console.log('Order rejected:', payload.data.businessRef);
    } else if (payload.eventType === 'invoice.expired') {
      console.log('Invoice expired:', payload.data.businessRef);
    }

    return res.status(200).json({ received: true });
  }
);
```

### ৪.৩ PHP Webhook Handler উদাহরণ

```php
<?php
$rawBody = file_get_contents('php://input');
$signature = strtolower(trim($_SERVER['HTTP_X_DHROON_SIGNATURE'] ?? ''));
$timestamp = (int)($_SERVER['HTTP_X_DHROON_TIMESTAMP'] ?? 0);
$secret = $_ENV['PAYLEDGER_WEBHOOK_SECRET'];

if (!$timestamp || abs(time() - $timestamp) > 300) {
    http_response_code(401);
    exit('Expired timestamp');
}

$expected = hash_hmac('sha256', $timestamp . '.' . $rawBody, $secret);
if (!hash_equals($expected, $signature)) {
    http_response_code(401);
    exit('Invalid signature');
}

$event = json_decode($rawBody, true);
if (($event['eventType'] ?? '') === 'invoice.paid') {
    $orderRef = $event['data']['businessRef'];
    // এখানে আপনার ডাটাবেজে $orderRef অর্ডারটিকে PAID হিসেবে আপডেট করুন
}

http_response_code(200);
echo json_encode(['received' => true]);
```

---

## ধাপ ৫: Webhook URL সেট বা পরিবর্তন করা (যদি আগে না দিয়ে থাকেন)

আপনি চাইলে ড্যাশবোর্ডে তৈরি করার সময় Webhook URL দিতে পারেন, অথবা পরে আপনার সার্ভার থেকে এই API কল করে সেট করতে পারেন:

```bash
curl -X PUT https://payment.dhroon.xyz/api/v1/integrations/ext/webhook \
  -H "X-Api-Key: pl_live_YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "webhookUrl": "https://yoursite.com/webhooks/payledger",
    "allowedEvents": ["invoice.paid", "payment.manual_pending", "invoice.rejected", "invoice.expired"]
  }'
```

---

## ধাপ ৬: স্ট্যাটাস চেক করা (অপশনাল)

Webhook ছাড়াও যেকোনো সময় সার্ভার থেকে পেমেন্টের সর্বশেষ অবস্থা চেক করতে পারেন:

```bash
curl https://payment.dhroon.xyz/api/v1/integrations/ext/invoices/PL-2026-XXXXXX/status \
  -H "X-Api-Key: pl_live_YOUR_API_KEY"
```

রেসপন্সে `status: "PAID"` এবং `payment_status: "SUCCESSFUL"` পেলে বুঝবেন পেমেন্ট সম্পূর্ণ সফল হয়েছে।
