# Dhroon PayLedger ইন্টিগ্রেশন গাইড (NestJS + Prisma + PostgreSQL + Next.js)

এই গাইডটি আপনার **NestJS + Prisma ORM + PostgreSQL** ব্যাকএন্ড এবং **Next.js + TypeScript + Tailwind CSS** ওয়েবসাইটে লাইভ **Dhroon PayLedger** (`https://payment.dhroon.xyz`) যুক্ত করার জন্য তৈরি করা হয়েছে।

এটি যুক্ত করলে আপনার ওয়েবসাইটের কাস্টমার `Mobile payment (bKash / Nagad / Rocket / Upay)` সিলেক্ট করে অর্ডার দিলে সরাসরি **PayLedger-এর ৫-ধাপের নিরাপদ পেমেন্ট পেজে** (`Choose Payment Method → Customer Number → Send Money → Verify TrxID → Paid`) যাবে এবং আপনার Android ফোনে SMS আসলেই আপনার PostgreSQL ডাটাবেজে অর্ডারটি অটোমেটিক **`PAID`** হয়ে যাবে।

> **নিরাপত্তা সতর্কতা:**  
> `PAYLEDGER_API_KEY` এবং `PAYLEDGER_WEBHOOK_SECRET` **কখনোই** Next.js ফ্রন্টএন্ড (`NEXT_PUBLIC_*`) বা ব্রাউজারে রাখবেন না। PayLedger-এর সাথে সব API যোগাযোগ শুধুমাত্র **NestJS ব্যাকএন্ড** থেকে করতে হবে।

---

## ১. PayLedger ড্যাশবোর্ড প্রস্তুতি (`https://payment.dhroon.xyz`)

কোড বসানোর আগে PayLedger অ্যাডমিন প্যানেলে নিচের ৩টি বিষয় নিশ্চিত করুন:

1. **Shops & Numbers:** আপনার Shop-এর অধীনে `BKASH`, `NAGAD`, `ROCKET`, `UPAY` বা `BANK_TRANSFER` নম্বর অ্যাড করা ও `Verified` অবস্থায় আছে কিনা।
2. **Android Phones & API → Paired Android Phones:** কমপক্ষে ১টি Android ফোন `Active (Approved)` ও `Online` থাকতে হবে *(ফোন Online না থাকলে পেমেন্ট পেজে ওই ফোনের নম্বর দেখাবে না)*।
3. **Android Phones & API → Connect Website or App (API):**
   - আপনার Shop সিলেক্ট করুন।
   - Website Name দিন (যেমন: `Dhroon Store`)।
   - **Webhook URL** হিসেবে আপনার NestJS ব্যাকএন্ডের পাবলিক ঠিকানা দিন:
     ```
     https://api.yourdomain.com/api/v1/webhooks/payledger
     ```
     *(যদি Next.js ও NestJS একই ডোমেইনে `/api/...` দিয়ে প্রক্সি করা থাকে, তাহলে `https://yourdomain.com/api/v1/webhooks/payledger` দেবেন।)*
   - **Create API Key** ক্লিক করে পাওয়া **`API Key`** ও **`Webhook Secret`** কপি করে রাখুন *(নিরাপত্তার জন্য এগুলো একবারই দেখায়)*।

---

## ২. NestJS ব্যাকএন্ড `.env` সেটআপ

আপনার **NestJS প্রজেক্টের `.env`** ফাইলে নিচের ভ্যারিয়েবলগুলো যোগ করুন:

```env
PAYLEDGER_BASE_URL="https://payment.dhroon.xyz"
PAYLEDGER_API_KEY="আপনার_PAYLEDGER_API_KEY"
PAYLEDGER_WEBHOOK_SECRET="whsec_আপনার_WEBHOOK_SECRET"
FRONTEND_URL="https://dhroon.com"
```

---

## ৩. NestJS `main.ts`-এ `rawBody` চালু করা (খুব জরুরি)

PayLedger Webhook-এর `X-DHROON-SIGNATURE` যাচাই করতে আসল **raw JSON body** লাগে। আপনার NestJS-এর `src/main.ts`-এ `rawBody: true` যোগ করুন:

```ts
// src/main.ts
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    rawBody: true, // Webhook HMAC ভেরিফিকেশনের জন্য আবশ্যক
  });

  app.enableCors({
    origin: [process.env.FRONTEND_URL || 'https://dhroon.com'],
    credentials: true,
  });

  await app.listen(process.env.PORT || 4000);
}
bootstrap();
```

---

## ৪. Prisma Schema আপডেট (`prisma/schema.prisma`)

আপনার `Order` মডেলে PayLedger ট্র্যাক করার জন্য নিচের ফিল্ডগুলো যোগ করুন:

```prisma
enum PaymentMethod {
  COD
  PAYLEDGER
}

enum OrderPaymentStatus {
  UNPAID
  PENDING_VERIFICATION
  PAID
  FAILED
}

model Order {
  id                  String             @id @default(cuid())
  orderCode           String             @unique
  customerPhone       String
  totalAmountBdt      Int                // পূর্ণ টাকায় (যেমন 609) বা প্রয়োজনে Decimal/Float
  paymentMethod       PaymentMethod      @default(COD)
  paymentStatus       OrderPaymentStatus @default(UNPAID)
  payledgerInvoiceRef String?            @unique
  payledgerTxId       String?
  paidAt              DateTime?
  createdAt           DateTime           @default(now())
  updatedAt           DateTime           @updatedAt
}
```

মাইগ্রেশন চালান:

```bash
npx prisma migrate dev --name add_payledger_payment_fields
```

---

## ৫. NestJS PayLedger মডিউল তৈরি

### ৫.১) `src/payledger/payledger.service.ts`

```ts
import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service'; // আপনার PrismaService পাথ অনুযায়ী ঠিক করুন

@Injectable()
export class PayLedgerService {
  private readonly logger = new Logger(PayLedgerService.name);
  private readonly baseUrl = (
    process.env.PAYLEDGER_BASE_URL || 'https://payment.dhroon.xyz'
  ).replace(/\/+$/, '');

  constructor(private readonly prisma: PrismaService) {}

  async createCheckoutForOrder(orderCode: string) {
    const order = await this.prisma.order.findUnique({
      where: { orderCode },
    });

    if (!order) {
      throw new BadRequestException('Order not found');
    }
    if (order.paymentStatus === 'PAID') {
      throw new BadRequestException('Order is already paid');
    }

    const apiKey = process.env.PAYLEDGER_API_KEY;
    if (!apiKey) {
      throw new Error('PAYLEDGER_API_KEY is not configured');
    }

    const expectedAmountMinor = Math.round(Number(order.totalAmountBdt) * 100);
    if (expectedAmountMinor <= 0) {
      throw new BadRequestException('Order amount must be greater than 0');
    }

    const res = await fetch(`${this.baseUrl}/api/v1/integrations/ext/invoices`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
        'Idempotency-Key': `order-${order.orderCode}`,
      },
      body: JSON.stringify({
        businessRef: order.orderCode,
        customerRef: order.customerPhone,
        expectedAmountMinor,
        currency: 'BDT',
        paymentChannel: 'MFS_TRANSFER',
        expiresInSeconds: 1800,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data?.invoice?.invoice_ref || !data?.checkoutUrl) {
      throw new BadRequestException(
        data?.message || 'Unable to create PayLedger checkout link',
      );
    }

    await this.prisma.order.update({
      where: { id: order.id },
      data: {
        paymentMethod: 'PAYLEDGER',
        paymentStatus: 'PENDING_VERIFICATION',
        payledgerInvoiceRef: String(data.invoice.invoice_ref),
      },
    });

    const frontendUrl = (process.env.FRONTEND_URL || 'https://dhroon.com').replace(/\/+$/, '');
    const returnUrl = encodeURIComponent(
      `${frontendUrl}/orders/${encodeURIComponent(order.orderCode)}?payment=returned`,
    );

    return {
      invoiceRef: String(data.invoice.invoice_ref),
      checkoutUrl: `${data.checkoutUrl}?returnUrl=${returnUrl}`,
    };
  }

  verifyWebhookSignature(
    rawBody: string,
    sigHeader?: string,
    tsHeader?: string,
  ): boolean {
    const secret = process.env.PAYLEDGER_WEBHOOK_SECRET || '';
    const ts = Number(tsHeader);

    if (!secret || !sigHeader || !Number.isFinite(ts)) {
      return false;
    }

    // ৫ মিনিট (300 সেকেন্ড) replay window চেক
    if (Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
      return false;
    }

    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${ts}.${rawBody}`)
      .digest('hex');

    const receivedBuf = Buffer.from(sigHeader.trim().toLowerCase(), 'hex');
    const expectedBuf = Buffer.from(expected, 'hex');

    return (
      receivedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(receivedBuf, expectedBuf)
    );
  }

  async handleWebhookEvent(event: {
    eventType: string;
    data?: Record<string, unknown>;
  }) {
    const invoiceRef = String(event?.data?.invoiceRef || '');
    if (!invoiceRef) {
      return { ok: true, ignored: true };
    }

    const order = await this.prisma.order.findUnique({
      where: { payledgerInvoiceRef: invoiceRef },
    });

    if (!order) {
      this.logger.warn(`Webhook received for unknown invoiceRef: ${invoiceRef}`);
      return { ok: true, ignored: true };
    }

    if (event.eventType === 'invoice.paid') {
      if (order.paymentStatus !== 'PAID') {
        await this.prisma.order.update({
          where: { id: order.id },
          data: {
            paymentStatus: 'PAID',
            payledgerTxId: event.data?.externalTxId
              ? String(event.data.externalTxId)
              : order.payledgerTxId,
            paidAt: event.data?.paidAt
              ? new Date(String(event.data.paidAt))
              : new Date(),
          },
        });
      }
      return { ok: true, updated: 'PAID' };
    }

    if (
      event.eventType === 'invoice.rejected' ||
      event.eventType === 'invoice.expired'
    ) {
      if (order.paymentStatus !== 'PAID') {
        await this.prisma.order.update({
          where: { id: order.id },
          data: { paymentStatus: 'FAILED' },
        });
      }
      return { ok: true, updated: 'FAILED' };
    }

    return { ok: true, eventType: event.eventType };
  }

  async getOrderPaymentStatus(orderCode: string) {
    const order = await this.prisma.order.findUnique({
      where: { orderCode },
      select: {
        orderCode: true,
        totalAmountBdt: true,
        paymentMethod: true,
        paymentStatus: true,
        payledgerInvoiceRef: true,
        payledgerTxId: true,
        paidAt: true,
      },
    });

    if (!order) {
      throw new BadRequestException('Order not found');
    }

    // Webhook দেরি হলে PayLedger API থেকে সরাসরি লাইভ স্ট্যাটাস সিঙ্ক করার ফলব্যাক
    if (
      order.paymentMethod === 'PAYLEDGER' &&
      order.paymentStatus === 'PENDING_VERIFICATION' &&
      order.payledgerInvoiceRef &&
      process.env.PAYLEDGER_API_KEY
    ) {
      try {
        const res = await fetch(
          `${this.baseUrl}/api/v1/integrations/ext/invoices/${encodeURIComponent(
            order.payledgerInvoiceRef,
          )}/status`,
          {
            headers: { 'X-Api-Key': process.env.PAYLEDGER_API_KEY },
          },
        );
        if (res.ok) {
          const remote = await res.json();
          if (remote?.status === 'PAID') {
            return await this.prisma.order.update({
              where: { orderCode },
              data: {
                paymentStatus: 'PAID',
                paidAt: remote.paid_at ? new Date(remote.paid_at) : new Date(),
              },
              select: {
                orderCode: true,
                totalAmountBdt: true,
                paymentMethod: true,
                paymentStatus: true,
                payledgerInvoiceRef: true,
                payledgerTxId: true,
                paidAt: true,
              },
            });
          }
          if (remote?.status === 'REJECTED' || remote?.status === 'EXPIRED') {
            return await this.prisma.order.update({
              where: { orderCode },
              data: { paymentStatus: 'FAILED' },
              select: {
                orderCode: true,
                totalAmountBdt: true,
                paymentMethod: true,
                paymentStatus: true,
                payledgerInvoiceRef: true,
                payledgerTxId: true,
                paidAt: true,
              },
            });
          }
        }
      } catch {
        // নেটওয়ার্ক সাময়িক সমস্যা হলে ডাটাবেজের বর্তমান স্ট্যাটাস দেখাবে
      }
    }

    return order;
  }
}
```

---

### ৫.২) `src/payledger/payledger.controller.ts`

```ts
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { PayLedgerService } from './payledger.service';

@Controller('api/v1')
export class PayLedgerController {
  constructor(private readonly payledgerService: PayLedgerService) {}

  // ১. Next.js থেকে Mobile payment সিলেক্ট করে অর্ডার দিলে এই রাউটে কল হবে
  @Post('payments/payledger/checkout')
  async createCheckout(@Body() body: { orderCode: string }) {
    if (!body?.orderCode) {
      throw new BadRequestException('orderCode is required');
    }
    return this.payledgerService.createCheckoutForOrder(body.orderCode);
  }

  // ২. PayLedger সার্ভার থেকে SMS ম্যাচ হওয়ার পর এখানে Webhook আসবে
  @Post('webhooks/payledger')
  @HttpCode(200)
  async receiveWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-dhroon-signature') signature?: string,
    @Headers('x-dhroon-timestamp') timestamp?: string,
  ) {
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : '';
    if (!rawBody) {
      throw new BadRequestException('Empty webhook body');
    }

    const isValid = this.payledgerService.verifyWebhookSignature(
      rawBody,
      signature,
      timestamp,
    );
    if (!isValid) {
      throw new UnauthorizedException('Invalid PayLedger webhook signature');
    }

    const event = JSON.parse(rawBody);
    return this.payledgerService.handleWebhookEvent(event);
  }

  // ৩. পেমেন্ট শেষে কাস্টমার returnUrl-এ ফিরলে স্ট্যাটাস দেখানোর জন্য
  @Get('payments/payledger/status/:orderCode')
  async getStatus(@Param('orderCode') orderCode: string) {
    return this.payledgerService.getOrderPaymentStatus(orderCode);
  }
}
```

### ৫.৩) `src/payledger/payledger.module.ts` ও `AppModule`-এ যুক্ত করুন

```ts
// src/payledger/payledger.module.ts
import { Module } from '@nestjs/common';
import { PayLedgerController } from './payledger.controller';
import { PayLedgerService } from './payledger.service';
import { PrismaModule } from '../prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [PayLedgerController],
  providers: [PayLedgerService],
  exports: [PayLedgerService],
})
export class PayLedgerModule {}
```

`src/app.module.ts`-এর `imports: [...]` অ্যারেতে `PayLedgerModule` যোগ করুন।

---

## ৬. Next.js ওয়েবসাইট (Shopping Bag + Return Page)

### ৬.১) Shopping Bag / Checkout বাটনে কানেক্ট করা

আপনার Next.js Shopping Bag কম্পোনেন্টে খেয়াল রাখবেন `Payment method` যেন **১বার** থাকে (ডাবল থাকলে ১টি বাদ দেবেন)। তারপর অর্ডার সাবমিট ফাংশনে নিচের কোডটি ব্যবহার করুন:

```tsx
'use client';

import { useState } from 'react';

type PaymentChoice = 'COD' | 'PAYLEDGER';

// আপনার Shopping Bag কম্পোনেন্টের ভেতরে:
const [paymentMethod, setPaymentMethod] = useState<PaymentChoice>('PAYLEDGER');
const [placingOrder, setPlacingOrder] = useState(false);

async function handlePlaceOrder() {
  setPlacingOrder(true);
  try {
    // ১) আপনার NestJS অর্ডার তৈরির API কল করে orderCode নিন
    const orderRes = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerPhone,
        addressType,
        items: cartItems,
        paymentMethod,
      }),
    });

    const orderData = await orderRes.json();
    if (!orderRes.ok) {
      throw new Error(orderData.message || 'Order creation failed');
    }

    // ২) যদি Cash on delivery হয় -> সাধারণ Thank You পেজে পাঠান
    if (paymentMethod === 'COD') {
      window.location.href = `/orders/${encodeURIComponent(orderData.orderCode)}`;
      return;
    }

    // ৩) যদি Mobile payment (PayLedger) হয় -> checkoutUrl নিয়ে PayLedger ৫-ধাপের পেজে পাঠান
    const payRes = await fetch(
      `${process.env.NEXT_PUBLIC_API_URL}/api/v1/payments/payledger/checkout`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderCode: orderData.orderCode }),
      },
    );

    const payData = await payRes.json();
    if (!payRes.ok || !payData.checkoutUrl) {
      throw new Error(payData.message || 'Unable to start PayLedger checkout');
    }

    // সরাসরি ৫-ধাপের PayLedger পেজে রিডাইরেক্ট করবে
    window.location.href = payData.checkoutUrl;
  } catch (err) {
    alert(err instanceof Error ? err.message : 'Something went wrong');
    setPlacingOrder(false);
  }
}
```

> **নোট:** আপনি চাইলে পেজ পরিবর্তন না করেও `<iframe src={checkoutUrl} />` দিয়ে Popup Modal হিসেবেও দেখাতে পারেন; তবে মোবাইল ও সব ব্রাউজারে ঝামেলাহীন কাজের জন্য `window.location.href = payData.checkoutUrl` সবচেয়ে নির্ভরযোগ্য।

---

### ৬.২) পেমেন্ট শেষে ফেরার পেজ (`app/orders/[orderCode]/page.tsx`)

কাস্টমার PayLedger থেকে পেমেন্ট সম্পন্ন করে `returnUrl`-এ ফিরে এলে অটোমেটিক স্ট্যাটাস আপডেট দেখাবে:

```tsx
'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';

interface OrderStatus {
  orderCode: string;
  totalAmountBdt: number;
  paymentMethod: 'COD' | 'PAYLEDGER';
  paymentStatus: 'UNPAID' | 'PENDING_VERIFICATION' | 'PAID' | 'FAILED';
  payledgerTxId?: string | null;
}

export default function OrderStatusPage() {
  const { orderCode } = useParams<{ orderCode: string }>();
  const [order, setOrder] = useState<OrderStatus | null>(null);

  useEffect(() => {
    if (!orderCode) return;

    let timer: ReturnType<typeof setInterval> | null = null;

    async function fetchStatus() {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL}/api/v1/payments/payledger/status/${encodeURIComponent(
          orderCode,
        )}`,
      );
      if (res.ok) {
        const data: OrderStatus = await res.json();
        setOrder(data);
        if (data.paymentStatus === 'PAID' || data.paymentStatus === 'FAILED') {
          if (timer) clearInterval(timer);
        }
      }
    }

    fetchStatus();
    timer = setInterval(fetchStatus, 3000);
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [orderCode]);

  if (!order) {
    return <div className="p-8 text-center text-sm text-slate-500">Loading order...</div>;
  }

  return (
    <div className="max-w-md mx-auto my-12 p-6 bg-white border border-slate-200 rounded-xl space-y-4 text-center">
      <div className="text-xs font-mono text-slate-500">Order #{order.orderCode}</div>

      {order.paymentStatus === 'PAID' ? (
        <>
          <h1 className="text-xl font-bold text-emerald-700">Payment Confirmed!</h1>
          <p className="text-xs text-slate-600">
            আপনার ৳{order.totalAmountBdt} পেমেন্ট সফলভাবে ভেরিফাই হয়েছে এবং অর্ডার কনফার্ম করা হয়েছে।
          </p>
        </>
      ) : order.paymentStatus === 'FAILED' ? (
        <>
          <h1 className="text-xl font-bold text-red-700">Payment Failed / Expired</h1>
          <p className="text-xs text-slate-600">
            পেমেন্ট ভেরিফাই করা যায়নি বা সময় শেষ হয়ে গেছে। অনুগ্রহ করে আবার চেষ্টা করুন।
          </p>
        </>
      ) : (
        <>
          <h1 className="text-xl font-bold text-amber-700">Verifying Payment...</h1>
          <p className="text-xs text-slate-600">
            ফোনের SMS যাচাই করা হচ্ছে। কয়েক সেকেন্ডের মধ্যেই অর্ডার আপডেট হয়ে যাবে।
          </p>
        </>
      )}

      {order.payledgerTxId && (
        <div className="text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg py-2 px-3">
          TrxID: {order.payledgerTxId}
        </div>
      )}
    </div>
  );
}
```

---

## ৭. লাইভ করার আগে ফাইনাল চেকলিস্ট

- [ ] PayLedger ড্যাশবোর্ডে কমপক্ষে ১টি Android ফোন **Online** এবং লিংক করা **bKash / Nagad / Rocket / Upay** নম্বর **Verified** আছে।
- [ ] NestJS `.env`-এ `PAYLEDGER_API_KEY` ও `PAYLEDGER_WEBHOOK_SECRET` বসানো হয়েছে (Next.js `.env`-এ নয়)।
- [ ] `src/main.ts`-এ `rawBody: true` চালু আছে, ফলে Webhook signature যাচাই কাজ করছে।
- [ ] `npx prisma migrate dev` চালিয়ে PostgreSQL ডাটাবেজে নতুন কলাম তৈরি হয়েছে।
- [ ] `৳১` বা `৳১০`-এর একটি টেস্ট অর্ডার করে পুরো ফ্লো (অর্ডার → ৫-ধাপের PayLedger পেজ → TrxID সাবমিট → SMS ম্যাচ → PostgreSQL-এ `PAID`) পরীক্ষা করা হয়েছে।
