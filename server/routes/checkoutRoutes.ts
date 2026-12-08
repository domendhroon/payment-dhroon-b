import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { getDb, withImmediateTransaction } from '../db/database.js';
import { InvoiceStatus } from '../db/types.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { submitPaymentAttempt, transitionInvoiceStatus } from '../services/verificationEngine.js';
import { computeDeviceHealth } from '../services/deviceReliabilityService.js';
import { generateId } from '../utils/crypto.js';
import { enqueueWebhookEvent } from '../services/webhookService.js';

export const checkoutRoutes = Router();

const checkoutReadLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  keyPrefix: 'chk_read',
});

const checkoutSubmitLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'chk_sub',
});

export function buildCheckoutUrls(invoiceRef: string, reqHost?: string, reqProto?: string) {
  const checkoutPath = `/pay/${encodeURIComponent(invoiceRef)}`;
  let baseUrl = '';
  if (env.appUrl) {
    baseUrl = env.appUrl.replace(/\/+$/, '');
  } else if (reqHost) {
    const proto = reqProto === 'https' ? 'https' : 'http';
    baseUrl = `${proto}://${reqHost}`;
  }
  return {
    checkoutPath,
    checkoutUrl: baseUrl ? `${baseUrl}${checkoutPath}` : checkoutPath,
  };
}

interface RawCheckoutInvoiceRow {
  id: string;
  business_id: string;
  business_name: string;
  integration_id: string | null;
  invoice_ref: string;
  business_ref: string;
  expected_amount_minor: number;
  currency: string;
  provider_id: string | null;
  locked_provider_code: string | null;
  locked_provider_name: string | null;
  receiving_account_id: string | null;
  payment_channel: string;
  status: InvoiceStatus;
  payment_status: string;
  paid_at: string | null;
  expires_at: string;
  created_at: string;
  settled_transaction_id: string | null;
  settled_tx_id: string | null;
  invoice_rowid: number;
}

function loadAndRefreshPublicInvoice(invoiceRefOrId: string): RawCheckoutInvoiceRow | null {
  const db = getDb();
  const query = `
    SELECT
      i.id,
      i.business_id,
      b.name AS business_name,
      i.integration_id,
      i.invoice_ref,
      i.business_ref,
      i.expected_amount_minor,
      i.currency,
      i.provider_id,
      p.code AS locked_provider_code,
      p.name AS locked_provider_name,
      i.receiving_account_id,
      i.payment_channel,
      i.status,
      i.payment_status,
      i.paid_at,
      i.expires_at,
      i.created_at,
      i.settled_transaction_id,
      t.external_tx_id AS settled_tx_id,
      i.rowid AS invoice_rowid
    FROM invoices i
    JOIN businesses b ON b.id = i.business_id
    LEFT JOIN payment_providers p ON p.id = i.provider_id
    LEFT JOIN transactions t ON t.id = i.settled_transaction_id
    WHERE i.invoice_ref = ? OR i.id = ?
    LIMIT 1
  `;

  const row = db.prepare(query).get(invoiceRefOrId, invoiceRefOrId) as
    | RawCheckoutInvoiceRow
    | undefined;
  if (!row) return null;

  const nonTerminalStatuses: InvoiceStatus[] = [
    'UNPAID',
    'VERIFICATION_PENDING',
    'AUTO_VERIFICATION_PENDING',
    'MANUAL_VERIFICATION_PENDING',
  ];

  if (
    nonTerminalStatuses.includes(row.status) &&
    new Date(row.expires_at).getTime() <= Date.now()
  ) {
    withImmediateTransaction(db, () => {
      const fresh = db
        .prepare('SELECT status, expires_at FROM invoices WHERE id = ?')
        .get(row.id) as { status: InvoiceStatus; expires_at: string } | undefined;
      if (
        fresh &&
        nonTerminalStatuses.includes(fresh.status) &&
        new Date(fresh.expires_at).getTime() <= Date.now()
      ) {
        transitionInvoiceStatus(db, {
          invoiceId: row.id,
          fromStatus: fresh.status,
          toStatus: 'EXPIRED',
          actorType: 'SYSTEM',
          reason: 'Invoice expired before checkout completion',
        });
        enqueueWebhookEvent(db, {
          businessId: row.business_id,
          integrationId: row.integration_id,
          eventId: generateId('evt'),
          eventType: 'invoice.expired',
          data: {
            invoiceId: row.id,
            invoiceRef: row.invoice_ref,
            status: 'EXPIRED',
          },
        });
      }
    });
    return (db.prepare(query).get(row.id, row.id) as RawCheckoutInvoiceRow | undefined) ?? row;
  }

  return row;
}

function buildPublicCheckoutPayload(row: RawCheckoutInvoiceRow) {
  const db = getDb();

  let accountQuery = `
    SELECT
      ra.id,
      ra.device_id,
      ra.account_number,
      ra.account_holder_name,
      ra.account_type,
      p.code AS provider_code,
      p.name AS provider_name,
      p.provider_type,
      d.id AS dev_id,
      d.device_uid AS dev_uid,
      d.device_name AS dev_name,
      d.status AS dev_status,
      d.last_heartbeat_at AS dev_last_heartbeat_at,
      d.last_successful_sync_at AS dev_last_successful_sync_at,
      d.approved_at AS dev_approved_at,
      d.created_at AS dev_created_at,
      d.offline_threshold_sec AS dev_offline_threshold_sec
    FROM receiving_accounts ra
    JOIN payment_providers p ON p.id = ra.provider_id
    LEFT JOIN android_devices d ON d.id = ra.device_id
    WHERE ra.business_id = ?
      AND ra.is_active = 1
      AND ra.verification_status = 'VERIFIED'
      AND p.is_active = 1
  `;
  const params: unknown[] = [row.business_id];

  if (row.receiving_account_id) {
    accountQuery += ' AND ra.id = ?';
    params.push(row.receiving_account_id);
  } else if (row.provider_id) {
    accountQuery += ' AND ra.provider_id = ?';
    params.push(row.provider_id);
  } else if (row.payment_channel === 'BANK_TRANSFER') {
    accountQuery += ` AND p.provider_type = 'BANK'`;
  } else if (row.payment_channel === 'MFS_TRANSFER') {
    accountQuery += ` AND p.provider_type IN ('MFS', 'BANK')`;
  }

  accountQuery += ' ORDER BY ra.rowid ASC';
  const rawAccounts = db.prepare(accountQuery).all(...params) as Array<{
    id: string;
    device_id: string | null;
    account_number: string;
    account_holder_name: string;
    account_type: 'PERSONAL' | 'AGENT' | 'MERCHANT' | 'BANK_ACCOUNT';
    provider_code: string;
    provider_name: string;
    provider_type: string;
    dev_id: string | null;
    dev_uid: string | null;
    dev_name: string | null;
    dev_status: string | null;
    dev_last_heartbeat_at: string | null;
    dev_last_successful_sync_at: string | null;
    dev_approved_at: string | null;
    dev_created_at: string | null;
    dev_offline_threshold_sec: number | null;
  }>;

  const nowMs = Date.now();
  const accounts = rawAccounts.filter((acc) => {
    // Only filter by device online state when the account is linked to a phone and not explicitly pinned
    if (row.receiving_account_id || !acc.device_id) {
      return true;
    }
    if (!acc.dev_id || !acc.dev_status) {
      return false;
    }
    const health = computeDeviceHealth(
      {
        id: acc.dev_id,
        device_uid: acc.dev_uid || acc.dev_id,
        device_name: acc.dev_name || acc.dev_id,
        status: acc.dev_status,
        last_heartbeat_at: acc.dev_last_heartbeat_at,
        last_successful_sync_at: acc.dev_last_successful_sync_at,
        approved_at: acc.dev_approved_at,
        created_at: acc.dev_created_at || new Date(nowMs).toISOString(),
        offline_threshold_sec: acc.dev_offline_threshold_sec ?? undefined,
      },
      nowMs
    );
    return health.isOnline;
  });

  const seqRow = db
    .prepare(
      `SELECT COUNT(*) AS seq
       FROM invoices
       WHERE business_id = ?
         AND rowid <= ?`
    )
    .get(row.business_id, row.invoice_rowid) as { seq: number } | undefined;
  const rotationIndex = Math.max(0, (seqRow?.seq ?? 1) - 1);

  const groupedMap = new Map<
    string,
    {
      providerCode: string;
      providerName: string;
      providerType: string;
      accounts: Array<{
        id: string;
        accountNumber: string;
        accountHolderName: string;
        accountType: 'PERSONAL' | 'AGENT' | 'MERCHANT' | 'BANK_ACCOUNT';
      }>;
    }
  >();

  for (const acc of accounts) {
    let entry = groupedMap.get(acc.provider_code);
    if (!entry) {
      entry = {
        providerCode: acc.provider_code,
        providerName: acc.provider_name,
        providerType: acc.provider_type,
        accounts: [],
      };
      groupedMap.set(acc.provider_code, entry);
    }
    entry.accounts.push({
      id: acc.id,
      accountNumber: acc.account_number,
      accountHolderName: acc.account_holder_name,
      accountType: acc.account_type,
    });
  }

  for (const entry of groupedMap.values()) {
    if (entry.accounts.length <= 1) continue;
    const byType = new Map<string, typeof entry.accounts>();
    for (const acc of entry.accounts) {
      const list = byType.get(acc.accountType) || [];
      list.push(acc);
      byType.set(acc.accountType, list);
    }
    const rotatedAll: typeof entry.accounts = [];
    for (const list of byType.values()) {
      const offset = rotationIndex % list.length;
      rotatedAll.push(...list.slice(offset), ...list.slice(0, offset));
    }
    entry.accounts = rotatedAll;
  }

  const lastAttempt = db
    .prepare(
      `SELECT
         pa.status,
         pa.payment_status,
         pa.submitted_tx_id,
         pa.review_reason,
         pa.created_at,
         p.code AS provider_code,
         p.name AS provider_name,
         ra.account_type
       FROM payment_attempts pa
       JOIN payment_providers p ON p.id = pa.provider_id
       LEFT JOIN receiving_accounts ra ON ra.id = pa.receiving_account_id
       WHERE pa.invoice_id = ?
       ORDER BY pa.created_at DESC
       LIMIT 1`
    )
    .get(row.id) as
    | {
        status: string;
        payment_status: string;
        submitted_tx_id: string | null;
        review_reason: string | null;
        created_at: string;
        provider_code: string;
        provider_name: string;
        account_type: string | null;
      }
    | undefined;

  return {
    invoice: {
      invoiceRef: row.invoice_ref,
      businessRef: row.business_ref,
      businessName: row.business_name,
      expectedAmountMinor: row.expected_amount_minor,
      currency: row.currency,
      paymentChannel: row.payment_channel,
      status: row.status,
      paymentStatus: row.payment_status,
      lockedProviderCode: row.locked_provider_code,
      lockedProviderName: row.locked_provider_name,
      lockedReceivingAccountId: row.receiving_account_id,
      paidAt: row.paid_at,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      settledTxId: row.settled_tx_id,
    },
    paymentOptions: Array.from(groupedMap.values()),
    lastAttempt: lastAttempt
      ? {
          status: lastAttempt.status,
          paymentStatus: lastAttempt.payment_status,
          submittedTxId: lastAttempt.submitted_tx_id,
          reviewReason: lastAttempt.review_reason,
          providerCode: lastAttempt.provider_code,
          providerName: lastAttempt.provider_name,
          accountType: lastAttempt.account_type,
          createdAt: lastAttempt.created_at,
        }
      : null,
  };
}

// GET /api/v1/checkout/:invoiceRef — Public hosted checkout details (no PII/secrets)
checkoutRoutes.get('/:invoiceRef', checkoutReadLimiter, (req, res) => {
  const row = loadAndRefreshPublicInvoice(req.params.invoiceRef);
  if (!row) {
    res.status(404).json({
      error: 'INVOICE_NOT_FOUND',
      message: 'Payment request not found.',
    });
    return;
  }

  res.json(buildPublicCheckoutPayload(row));
});

const checkoutSubmitSchema = z.object({
  providerCode: z.string().min(2).max(40),
  receivingAccountId: z.string().max(80).optional(),
  senderNumber: z.string().min(6).max(32),
  submittedTxId: z.string().max(64).nullable().optional(),
});

// POST /api/v1/checkout/:invoiceRef/submit — Customer submits payment from hosted checkout page
checkoutRoutes.post('/:invoiceRef/submit', checkoutSubmitLimiter, (req, res) => {
  const parsed = checkoutSubmitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Please provide a valid sender number and transaction reference.',
      details: parsed.error.flatten(),
    });
    return;
  }

  const row = loadAndRefreshPublicInvoice(req.params.invoiceRef);
  if (!row) {
    res.status(404).json({
      error: 'INVOICE_NOT_FOUND',
      message: 'Payment request not found.',
    });
    return;
  }

  const db = getDb();
  const normalizedCode = parsed.data.providerCode.trim().toUpperCase();

  if (row.payment_channel === 'COD') {
    res.status(400).json({
      error: 'CHANNEL_NOT_SUPPORTED',
      message: 'Cash on Delivery orders cannot be settled through digital MFS checkout.',
    });
    return;
  }

  if (row.locked_provider_code && row.locked_provider_code !== normalizedCode) {
    res.status(400).json({
      error: 'PROVIDER_LOCKED',
      message: `This payment request is locked to ${row.locked_provider_name || row.locked_provider_code}.`,
    });
    return;
  }

  if (row.payment_channel === 'BANK_TRANSFER' && normalizedCode !== 'BANK_TRANSFER') {
    res.status(400).json({
      error: 'CHANNEL_MISMATCH',
      message: 'This payment request requires a Bank Transfer.',
    });
    return;
  }

  let targetReceivingAccountId =
    parsed.data.receivingAccountId?.trim() || row.receiving_account_id || undefined;
  if (
    row.receiving_account_id &&
    targetReceivingAccountId &&
    row.receiving_account_id !== targetReceivingAccountId
  ) {
    res.status(400).json({
      error: 'ACCOUNT_LOCKED',
      message: 'This payment request is locked to a specific receiving account.',
    });
    return;
  }

  if (targetReceivingAccountId) {
    const account = db
      .prepare(
        `SELECT ra.id
         FROM receiving_accounts ra
         JOIN payment_providers p ON p.id = ra.provider_id
         WHERE ra.id = ?
           AND ra.business_id = ?
           AND ra.is_active = 1
           AND ra.verification_status = 'VERIFIED'
           AND p.code = ?`
      )
      .get(targetReceivingAccountId, row.business_id, normalizedCode) as { id: string } | undefined;

    if (!account) {
      res.status(400).json({
        error: 'INVALID_RECEIVING_ACCOUNT',
        message: 'Selected receiving account is unavailable for this shop and payment method.',
      });
      return;
    }
    targetReceivingAccountId = account.id;
  } else {
    const fallbackAcc = db
      .prepare(
        `SELECT ra.id
         FROM receiving_accounts ra
         JOIN payment_providers p ON p.id = ra.provider_id
         WHERE ra.business_id = ?
           AND ra.is_active = 1
           AND ra.verification_status = 'VERIFIED'
           AND p.code = ?
         ORDER BY ra.created_at ASC
         LIMIT 1`
      )
      .get(row.business_id, normalizedCode) as { id: string } | undefined;

    if (!fallbackAcc) {
      res.status(400).json({
        error: 'NO_VERIFIED_RECEIVING_ACCOUNT',
        message: `No verified ${normalizedCode} receiving number is configured for this shop.`,
      });
      return;
    }
    targetReceivingAccountId = fallbackAcc.id;
  }

  try {
    const attemptResult = submitPaymentAttempt(db, {
      invoiceId: row.id,
      businessId: row.business_id,
      providerCode: normalizedCode,
      receivingAccountId: targetReceivingAccountId,
      senderNumber: parsed.data.senderNumber.trim(),
      submittedTxId: parsed.data.submittedTxId?.trim() || null,
      submittedAmountMinor: row.expected_amount_minor,
      actorType: 'SYSTEM',
      actorId: 'hosted_checkout',
    });

    const refreshed = loadAndRefreshPublicInvoice(row.id) ?? row;
    const publicPayload = buildPublicCheckoutPayload(refreshed);

    res.status(201).json({
      verificationOutcome: attemptResult.verificationOutcome,
      reason: attemptResult.reason,
      ...publicPayload,
    });
  } catch (err) {
    res.status(400).json({
      error: 'PAYMENT_SUBMISSION_FAILED',
      message: err instanceof Error ? err.message : 'Unable to submit payment details.',
    });
  }
});
