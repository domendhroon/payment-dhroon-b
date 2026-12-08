import { DbInstance, withImmediateTransaction } from '../../db/database.js';
import { InvoiceStatus, PaymentChannel } from '../../db/types.js';
import { generateId, normalizePhoneNumber, normalizeTxId } from '../../utils/crypto.js';
import { createSecurityAlert, writeAuditLog } from '../auditService.js';
import { computeDeviceHealth } from '../deviceReliabilityService.js';
import { enqueueWebhookEvent } from '../webhookService.js';
import {
  ALLOWED_INCOMING_TX_TYPES,
  mapInvoiceStatusToPaymentStatus,
  transitionInvoiceStatus,
} from './invoiceTransitions.js';

export interface CreateInvoiceInput {
  businessId: string;
  integrationId?: string | null;
  businessRef: string;
  externalRef?: string | null;
  customerRef?: string | null;
  expectedAmountMinor: number;
  currency?: string;
  providerCode?: string | null;
  receivingAccountId?: string | null;
  paymentChannel?: PaymentChannel;
  idempotencyKey?: string | null;
  expiresInSeconds?: number;
  actorType: 'USER' | 'INTEGRATION' | 'SYSTEM';
  actorId?: string | null;
}

export function createInvoice(db: DbInstance, input: CreateInvoiceInput) {
  return withImmediateTransaction(db, () => {
    if (!Number.isInteger(input.expectedAmountMinor) || input.expectedAmountMinor <= 0) {
      throw new Error('Expected amount must be a positive integer in minor units');
    }

    if (input.idempotencyKey) {
      const existing = db
        .prepare('SELECT * FROM invoices WHERE business_id = ? AND idempotency_key = ?')
        .get(input.businessId, input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) {
        return { invoice: existing, idempotentReplay: true };
      }
    }

    const business = db
      .prepare('SELECT id, status, default_currency FROM businesses WHERE id = ?')
      .get(input.businessId) as
      | { id: string; status: string; default_currency: string }
      | undefined;
    if (!business || business.status !== 'ACTIVE') {
      throw new Error('Business not found or inactive');
    }

    const currency = (input.currency || business.default_currency || 'BDT').toUpperCase();
    const paymentChannel: PaymentChannel = input.paymentChannel || 'MFS_TRANSFER';

    let providerId: string | null = null;
    if (input.providerCode) {
      const provider = db
        .prepare('SELECT id, is_active FROM payment_providers WHERE code = ?')
        .get(input.providerCode.toUpperCase()) as { id: string; is_active: number } | undefined;
      if (!provider || !provider.is_active) {
        throw new Error(`Payment provider ${input.providerCode} not found or inactive`);
      }
      providerId = provider.id;
    }

    let receivingAccount:
      | { id: string; provider_id: string; account_number: string; account_holder_name: string; account_type: string }
      | undefined;

    if (input.receivingAccountId) {
      receivingAccount = db
        .prepare(
          `SELECT id, provider_id, account_number, account_holder_name, account_type
           FROM receiving_accounts
           WHERE id = ? AND business_id = ? AND is_active = 1 AND verification_status = 'VERIFIED'`
        )
        .get(input.receivingAccountId, input.businessId) as typeof receivingAccount;
      if (!receivingAccount) {
        throw new Error('Receiving account not found for this business, unverified, or inactive');
      }
      if (providerId && receivingAccount.provider_id !== providerId) {
        throw new Error('Receiving account does not match specified payment provider');
      }
      providerId = receivingAccount.provider_id;
    } else if (providerId && paymentChannel !== 'COD') {
      const rawCandidates = db
        .prepare(
          `SELECT ra.id, ra.provider_id, ra.device_id, ra.account_number, ra.account_holder_name, ra.account_type,
                  d.id AS dev_id, d.device_uid AS dev_uid, d.device_name AS dev_name, d.status AS dev_status,
                  d.last_heartbeat_at AS dev_last_heartbeat_at,
                  d.last_successful_sync_at AS dev_last_successful_sync_at,
                  d.approved_at AS dev_approved_at, d.created_at AS dev_created_at,
                  d.offline_threshold_sec AS dev_offline_threshold_sec
           FROM receiving_accounts ra
           LEFT JOIN android_devices d ON d.id = ra.device_id
           WHERE ra.business_id = ? AND ra.provider_id = ? AND ra.is_active = 1 AND ra.verification_status = 'VERIFIED'
           ORDER BY ra.rowid ASC`
        )
        .all(input.businessId, providerId) as Array<
        NonNullable<typeof receivingAccount> & {
          device_id: string | null;
          dev_id: string | null;
          dev_uid: string | null;
          dev_name: string | null;
          dev_status: string | null;
          dev_last_heartbeat_at: string | null;
          dev_last_successful_sync_at: string | null;
          dev_approved_at: string | null;
          dev_created_at: string | null;
          dev_offline_threshold_sec: number | null;
        }
      >;
      const nowMs = Date.now();
      const candidates = rawCandidates.filter((acc) => {
        if (!acc.device_id) return true;
        if (!acc.dev_id || !acc.dev_status) return false;
        return computeDeviceHealth(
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
        ).isOnline;
      });
      if (candidates.length > 0) {
        const invCountRow = db
          .prepare('SELECT COUNT(*) AS c FROM invoices WHERE business_id = ?')
          .get(input.businessId) as { c: number };
        receivingAccount = candidates[(invCountRow?.c ?? 0) % candidates.length];
      }
    }

    // Only pin receiving_account_id when caller explicitly requested a specific account;
    // provider-only invoices stay dynamic so checkout can filter offline phones and rotate across accounts.
    const pinnedReceivingAccountId = input.receivingAccountId ? receivingAccount?.id ?? null : null;

    const initialStatus: InvoiceStatus =
      paymentChannel === 'COD' ? 'MANUAL_VERIFICATION_PENDING' : 'UNPAID';
    const initialPaymentStatus = mapInvoiceStatusToPaymentStatus(initialStatus);
    const ttlMs = (input.expiresInSeconds ?? 1800) * 1000;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    const id = generateId('inv');
    const invoiceRef = `INV-${Date.now().toString(36).toUpperCase()}-${generateId().slice(0, 6).toUpperCase()}`;

    const instructions =
      paymentChannel === 'COD'
        ? {
            channel: 'COD',
            message: 'Cash on Delivery: Pay exact amount to authorized courier upon delivery.',
            exactAmountMinor: input.expectedAmountMinor,
            currency,
          }
        : {
            channel: paymentChannel,
            receivingAccountNumber: receivingAccount?.account_number ?? null,
            receivingAccountHolder: receivingAccount?.account_holder_name ?? null,
            receivingAccountType: receivingAccount?.account_type ?? null,
            exactAmountMinor: input.expectedAmountMinor,
            currency,
            policy: 'FULL_SINGLE_TRANSACTION_ONLY',
          };

    db.prepare(
      `INSERT INTO invoices (
        id, business_id, integration_id, invoice_ref, business_ref, external_ref, customer_ref,
        expected_amount_minor, currency, provider_id, receiving_account_id, payment_channel,
        status, payment_status, idempotency_key, payment_instructions_json, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.businessId,
      input.integrationId ?? null,
      invoiceRef,
      input.businessRef,
      input.externalRef ?? null,
      input.customerRef ?? null,
      input.expectedAmountMinor,
      currency,
      providerId,
      pinnedReceivingAccountId,
      paymentChannel,
      initialStatus,
      initialPaymentStatus,
      input.idempotencyKey ?? null,
      JSON.stringify(instructions),
      expiresAt
    );

    db.prepare(
      `INSERT INTO invoice_status_history (
        id, invoice_id, from_status, to_status, actor_type, actor_id, reason
      ) VALUES (?, ?, NULL, ?, ?, ?, 'Invoice created')`
    ).run(generateId('ish'), id, initialStatus, input.actorType, input.actorId ?? null);

    writeAuditLog(db, {
      businessId: input.businessId,
      actorType: input.actorType,
      actorId: input.actorId,
      action: 'INVOICE_CREATED',
      resourceType: 'INVOICE',
      resourceId: id,
      newState: {
        invoiceRef,
        expectedAmountMinor: input.expectedAmountMinor,
        currency,
        status: initialStatus,
      },
    });

    const created = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as Record<string, unknown>;
    return { invoice: created, idempotentReplay: false };
  });
}

export interface SubmitPaymentAttemptInput {
  invoiceId: string;
  businessId: string;
  providerCode: string;
  receivingAccountId?: string | null;
  senderNumber: string;
  submittedTxId?: string | null;
  submittedAmountMinor?: number | null;
  actorType: 'USER' | 'INTEGRATION' | 'SYSTEM';
  actorId?: string | null;
}

export interface AttemptResult {
  attempt: Record<string, unknown>;
  invoice: Record<string, unknown>;
  verificationOutcome:
    | 'AUTO_PAID'
    | 'AUTO_PENDING_SMS'
    | 'MANUAL_VERIFICATION_PENDING'
    | 'REJECTED_AMOUNT_MISMATCH'
    | 'REJECTED_REPLAY_TXID'
    | 'OVERPAID_MANUAL_REVIEW'
    | 'FAILED';
  reason: string;
}

export function submitPaymentAttempt(
  db: DbInstance,
  input: SubmitPaymentAttemptInput
): AttemptResult {
  let expiredError = false;
  const result = withImmediateTransaction<AttemptResult | null>(db, () => {
    const invoice = db
      .prepare('SELECT * FROM invoices WHERE id = ? AND business_id = ?')
      .get(input.invoiceId, input.businessId) as
      | {
          id: string;
          business_id: string;
          integration_id: string | null;
          invoice_ref: string;
          expected_amount_minor: number;
          currency: string;
          provider_id: string | null;
          receiving_account_id: string | null;
          payment_channel: PaymentChannel;
          status: InvoiceStatus;
          expires_at: string;
          settled_transaction_id: string | null;
        }
      | undefined;

    if (!invoice) {
      throw new Error('Invoice not found for this business');
    }

    if (invoice.status === 'PAID') {
      throw new Error('Invoice is already PAID');
    }
    if (['REJECTED', 'EXPIRED', 'REVERSED'].includes(invoice.status)) {
      throw new Error(`Invoice is in terminal state ${invoice.status}`);
    }

    if (new Date(invoice.expires_at).getTime() <= Date.now()) {
      transitionInvoiceStatus(db, {
        invoiceId: invoice.id,
        fromStatus: invoice.status,
        toStatus: 'EXPIRED',
        actorType: 'SYSTEM',
        reason: 'Invoice expired before payment verification',
      });
      enqueueWebhookEvent(db, {
        businessId: invoice.business_id,
        integrationId: invoice.integration_id,
        eventId: generateId('evt'),
        eventType: 'invoice.expired',
        data: { invoiceId: invoice.id, invoiceRef: invoice.invoice_ref, status: 'EXPIRED' },
      });
      expiredError = true;
      return null;
    }

    if (invoice.payment_channel === 'COD') {
      throw new Error('COD invoices cannot use automated MFS payment attempts');
    }

    const provider = db
      .prepare('SELECT * FROM payment_providers WHERE code = ? AND is_active = 1')
      .get(input.providerCode.toUpperCase()) as
      | { id: string; code: string; provider_type: string; currency: string; txid_regex: string }
      | undefined;
    if (!provider) {
      throw new Error(`Provider ${input.providerCode} not found or inactive`);
    }
    if (invoice.provider_id && invoice.provider_id !== provider.id) {
      throw new Error('Submitted provider does not match invoice payment provider');
    }

    if (
      invoice.receiving_account_id &&
      input.receivingAccountId &&
      input.receivingAccountId !== invoice.receiving_account_id
    ) {
      throw new Error('Submitted receiving account does not match locked invoice account');
    }

    const targetAccountId = input.receivingAccountId || invoice.receiving_account_id;
    if (targetAccountId) {
      const validTargetAcc = db
        .prepare(
          `SELECT id FROM receiving_accounts
           WHERE id = ? AND business_id = ? AND provider_id = ? AND is_active = 1 AND verification_status = 'VERIFIED'`
        )
        .get(targetAccountId, invoice.business_id, provider.id);
      if (!validTargetAcc) {
        throw new Error('Receiving account not found, unverified, or inactive for this business');
      }
    }

    const trimmedSender = input.senderNumber.trim();
    const digitsSender = normalizePhoneNumber(trimmedSender);
    let normalizedSender = digitsSender;
    if (provider.provider_type === 'BANK' || invoice.payment_channel === 'BANK_TRANSFER') {
      if (trimmedSender.length < 4) {
        throw new Error('Please provide a valid bank account or sender reference');
      }
      normalizedSender = digitsSender.length >= 6 ? digitsSender : trimmedSender;
    } else if (digitsSender.length < 6) {
      throw new Error('Please provide a valid sender mobile number (at least 6 digits)');
    }
    const submittedAmountMinor = input.submittedAmountMinor ?? invoice.expected_amount_minor;

    if (submittedAmountMinor !== invoice.expected_amount_minor) {
      const attemptId = generateId('att');
      const isOver = submittedAmountMinor > invoice.expected_amount_minor;
      db.prepare(
        `INSERT INTO payment_attempts (
          id, invoice_id, business_id, provider_id, receiving_account_id, sender_number,
          submitted_tx_id, submitted_amount_minor, currency, attempt_mode, status, payment_status, review_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'AUTO', ?, ?, ?)`
      ).run(
        attemptId,
        invoice.id,
        invoice.business_id,
        provider.id,
        targetAccountId,
        normalizedSender,
        input.submittedTxId ? normalizeTxId(input.submittedTxId) : null,
        submittedAmountMinor,
        invoice.currency,
        isOver ? 'OVERPAID' : 'FAILED',
        isOver ? 'REVIEW_REQUIRED' : 'REJECTED',
        isOver
          ? 'Overpayment not auto-approved; requires manual review'
          : 'Partial/underpayment rejected by full-payment policy'
      );

      createSecurityAlert(db, {
        businessId: invoice.business_id,
        alertType: isOver ? 'OVERPAYMENT_ATTEMPT' : 'UNDERPAYMENT_ATTEMPT',
        severity: 'MEDIUM',
        title: `Amount mismatch on invoice ${invoice.invoice_ref}`,
        details: {
          expectedAmountMinor: invoice.expected_amount_minor,
          submittedAmountMinor,
        },
      });

      if (isOver) {
        transitionInvoiceStatus(db, {
          invoiceId: invoice.id,
          fromStatus: invoice.status,
          toStatus: 'OVERPAID',
          actorType: input.actorType,
          actorId: input.actorId,
          reason: 'Customer submitted overpayment amount',
        });
      }

      const attemptRow = db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(attemptId) as Record<string, unknown>;
      const updatedInv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id) as Record<string, unknown>;
      return {
        attempt: attemptRow,
        invoice: updatedInv,
        verificationOutcome: isOver ? 'OVERPAID_MANUAL_REVIEW' : 'REJECTED_AMOUNT_MISMATCH',
        reason: isOver
          ? 'Overpayment requires manual review'
          : 'Partial payment is not permitted; full invoice amount required',
      };
    }

    const cleanedTxId = input.submittedTxId?.trim() ? normalizeTxId(input.submittedTxId) : null;

    if (!cleanedTxId) {
      const attemptId = generateId('att');
      db.prepare(
        `INSERT INTO payment_attempts (
          id, invoice_id, business_id, provider_id, receiving_account_id, sender_number,
          submitted_tx_id, submitted_amount_minor, currency, attempt_mode, status, payment_status
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 'MANUAL', 'MANUAL_VERIFICATION_PENDING', 'REVIEW_REQUIRED')`
      ).run(
        attemptId,
        invoice.id,
        invoice.business_id,
        provider.id,
        targetAccountId,
        normalizedSender,
        submittedAmountMinor,
        invoice.currency
      );

      transitionInvoiceStatus(db, {
        invoiceId: invoice.id,
        fromStatus: invoice.status,
        toStatus: 'MANUAL_VERIFICATION_PENDING',
        actorType: input.actorType,
        actorId: input.actorId,
        reason: 'Payment attempt submitted without Transaction ID; awaiting manual verification',
      });

      enqueueWebhookEvent(db, {
        businessId: invoice.business_id,
        integrationId: invoice.integration_id,
        eventId: generateId('evt'),
        eventType: 'payment.manual_pending',
        data: {
          invoiceId: invoice.id,
          invoiceRef: invoice.invoice_ref,
          attemptId,
          status: 'MANUAL_VERIFICATION_PENDING',
        },
      });

      writeAuditLog(db, {
        businessId: invoice.business_id,
        actorType: input.actorType,
        actorId: input.actorId,
        action: 'PAYMENT_ATTEMPT_MANUAL_CREATED',
        resourceType: 'PAYMENT_ATTEMPT',
        resourceId: attemptId,
        newState: { invoiceId: invoice.id, senderNumber: normalizedSender },
      });

      return {
        attempt: db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(attemptId) as Record<string, unknown>,
        invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id) as Record<string, unknown>,
        verificationOutcome: 'MANUAL_VERIFICATION_PENDING',
        reason: 'No Transaction ID provided; queued for manual administrator verification',
      };
    }

    const recentAttemptCount = (
      db
        .prepare(
          `SELECT COUNT(*) as cnt FROM payment_attempts
           WHERE invoice_id = ? AND created_at >= datetime('now', '-15 minutes')`
        )
        .get(invoice.id) as { cnt: number }
    ).cnt;

    if (recentAttemptCount >= 5) {
      createSecurityAlert(db, {
        businessId: invoice.business_id,
        alertType: 'TXID_PROBING_DETECTED',
        severity: 'HIGH',
        title: `Excessive payment verification attempts on ${invoice.invoice_ref}`,
        details: { invoiceId: invoice.id, recentAttemptCount },
      });
    }

    const alreadySettledTx = db
      .prepare(
        `SELECT id, settled_invoice_id, business_id FROM transactions
         WHERE business_id = ? AND provider_id = ? AND external_tx_id = ? AND settled_invoice_id IS NOT NULL`
      )
      .get(invoice.business_id, provider.id, cleanedTxId) as
      | { id: string; settled_invoice_id: string; business_id: string }
      | undefined;

    const alreadyUsedAttempt = !alreadySettledTx
      ? (db
          .prepare(
            `SELECT pa.id, pa.invoice_id, i.status AS invoice_status
             FROM payment_attempts pa
             JOIN invoices i ON i.id = pa.invoice_id
             WHERE pa.business_id = ?
               AND pa.provider_id = ?
               AND pa.submitted_tx_id = ?
               AND pa.invoice_id != ?
               AND (
                 pa.status = 'PAID'
                 OR (pa.status = 'OVERPAID' AND i.status = 'OVERPAID')
                 OR (
                   pa.status IN ('AUTO_VERIFICATION_PENDING', 'MANUAL_VERIFICATION_PENDING')
                   AND i.status IN ('AUTO_VERIFICATION_PENDING', 'MANUAL_VERIFICATION_PENDING', 'VERIFICATION_PENDING')
                 )
               )
             LIMIT 1`
          )
          .get(invoice.business_id, provider.id, cleanedTxId, invoice.id) as
          | { id: string; invoice_id: string; invoice_status: string }
          | undefined)
      : undefined;

    if (alreadySettledTx || alreadyUsedAttempt) {
      const conflictInvoiceId = alreadySettledTx?.settled_invoice_id ?? alreadyUsedAttempt!.invoice_id;
      const attemptId = generateId('att');
      db.prepare(
        `INSERT INTO payment_attempts (
          id, invoice_id, business_id, provider_id, receiving_account_id, sender_number,
          submitted_tx_id, submitted_amount_minor, currency, attempt_mode, status, payment_status, review_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'AUTO', 'REJECTED', 'DUPLICATE', 'Transaction ID has already been used')`
      ).run(
        attemptId,
        invoice.id,
        invoice.business_id,
        provider.id,
        targetAccountId,
        normalizedSender,
        cleanedTxId,
        submittedAmountMinor,
        invoice.currency
      );

      createSecurityAlert(db, {
        businessId: invoice.business_id,
        alertType: 'TXID_REPLAY_ATTEMPT',
        severity: 'CRITICAL',
        title: `Duplicate TxID ${cleanedTxId} replay attempted on ${invoice.invoice_ref}`,
        details: {
          submittedTxId: cleanedTxId,
          existingInvoiceId: conflictInvoiceId,
          attemptingInvoiceId: invoice.id,
        },
      });

      return {
        attempt: db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(attemptId) as Record<string, unknown>,
        invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id) as Record<string, unknown>,
        verificationOutcome: 'REJECTED_REPLAY_TXID',
        reason: 'Transaction ID has already been used',
      };
    }

    db.prepare(
      `UPDATE payment_attempts
       SET status = 'FAILED',
           payment_status = 'REJECTED',
           review_reason = COALESCE(review_reason, 'Superseded by newer payment submission'),
           updated_at = ?
       WHERE invoice_id = ? AND status = 'AUTO_VERIFICATION_PENDING'`
    ).run(new Date().toISOString(), invoice.id);

    const attemptId = generateId('att');
    db.prepare(
      `INSERT INTO payment_attempts (
        id, invoice_id, business_id, provider_id, receiving_account_id, sender_number,
        submitted_tx_id, submitted_amount_minor, currency, attempt_mode, status, payment_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'AUTO', 'AUTO_VERIFICATION_PENDING', 'PENDING_VERIFICATION')`
    ).run(
      attemptId,
      invoice.id,
      invoice.business_id,
      provider.id,
      targetAccountId,
      normalizedSender,
      cleanedTxId,
      submittedAmountMinor,
      invoice.currency
    );

    transitionInvoiceStatus(db, {
      invoiceId: invoice.id,
      fromStatus: invoice.status,
      toStatus: 'AUTO_VERIFICATION_PENDING',
      actorType: input.actorType,
      actorId: input.actorId,
      reason: 'Customer submitted Transaction ID; running strict verification',
    });

    const matchResult = evaluateAutoMatchInsideTx(db, attemptId);
    return {
      attempt: db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(attemptId) as Record<string, unknown>,
      invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id) as Record<string, unknown>,
      verificationOutcome: matchResult.outcome,
      reason: matchResult.reason,
    };
  });

  if (expiredError || !result) {
    throw new Error('Invoice has expired');
  }
  return result;
}

export function evaluateAutoMatchInsideTx(
  db: DbInstance,
  attemptId: string
): {
  outcome: AttemptResult['verificationOutcome'];
  reason: string;
} {
  const attempt = db
    .prepare('SELECT * FROM payment_attempts WHERE id = ?')
    .get(attemptId) as {
    id: string;
    invoice_id: string;
    business_id: string;
    provider_id: string;
    receiving_account_id: string | null;
    sender_number: string;
    submitted_tx_id: string | null;
    submitted_amount_minor: number;
    currency: string;
    status: string;
  };

  if (!attempt || !attempt.submitted_tx_id) {
    return { outcome: 'MANUAL_VERIFICATION_PENDING', reason: 'Missing Transaction ID' };
  }

  const invoice = db
    .prepare('SELECT * FROM invoices WHERE id = ?')
    .get(attempt.invoice_id) as {
    id: string;
    business_id: string;
    integration_id: string | null;
    invoice_ref: string;
    expected_amount_minor: number;
    currency: string;
    provider_id: string | null;
    receiving_account_id: string | null;
    status: InvoiceStatus;
    expires_at: string;
  };

  if (new Date(invoice.expires_at).getTime() <= Date.now()) {
    transitionInvoiceStatus(db, {
      invoiceId: invoice.id,
      fromStatus: invoice.status,
      toStatus: 'EXPIRED',
      actorType: 'SYSTEM',
      reason: 'Invoice expired before SMS match',
    });
    enqueueWebhookEvent(db, {
      businessId: invoice.business_id,
      integrationId: invoice.integration_id,
      eventId: generateId('evt'),
      eventType: 'invoice.expired',
      data: { invoiceId: invoice.id, invoiceRef: invoice.invoice_ref, status: 'EXPIRED' },
    });
    return { outcome: 'FAILED', reason: 'Invoice expired' };
  }

  const tx = db
    .prepare(
      `SELECT * FROM transactions
       WHERE business_id = ?
         AND provider_id = ?
         AND external_tx_id = ?
         AND settled_invoice_id IS NULL
       LIMIT 1`
    )
    .get(attempt.business_id, attempt.provider_id, attempt.submitted_tx_id) as
    | {
        id: string;
        receiving_account_id: string;
        sender_number: string | null;
        external_tx_id: string;
        amount_minor: number;
        currency: string;
        tx_type: string;
        tx_direction: string;
        tx_status: string;
        fraud_score: number;
        settled_invoice_id: string | null;
      }
    | undefined;

  if (!tx) {
    return {
      outcome: 'AUTO_PENDING_SMS',
      reason: 'Awaiting matching incoming SMS evidence from assigned Android device',
    };
  }

  if (tx.tx_direction !== 'INCOMING') {
    flagAttemptMismatch(db, attempt.id, invoice, tx.id, 'INVALID_TX_DIRECTION', 'Outgoing or non-credit transaction cannot settle an invoice');
    return { outcome: 'MANUAL_VERIFICATION_PENDING', reason: 'Transaction direction is not incoming credit' };
  }

  const recvAccount = db
    .prepare(
      `SELECT id FROM receiving_accounts
       WHERE id = ? AND business_id = ? AND is_active = 1 AND verification_status = 'VERIFIED'`
    )
    .get(tx.receiving_account_id, invoice.business_id);
  if (!recvAccount) {
    flagAttemptMismatch(db, attempt.id, invoice, tx.id, 'UNVERIFIED_RECEIVING_ACCOUNT', 'Receiving account is inactive or unverified');
    return { outcome: 'MANUAL_VERIFICATION_PENDING', reason: 'Receiving account not verified' };
  }

  const expectedAccount = attempt.receiving_account_id || invoice.receiving_account_id;
  if (expectedAccount && tx.receiving_account_id !== expectedAccount) {
    flagAttemptMismatch(db, attempt.id, invoice, tx.id, 'RECEIVING_ACCOUNT_MISMATCH', 'SMS transaction landed in a different receiving account');
    return { outcome: 'MANUAL_VERIFICATION_PENDING', reason: 'Receiving account mismatch; escalated to manual review' };
  }

  const txSender = tx.sender_number ? normalizePhoneNumber(tx.sender_number) : '';
  const attSender = normalizePhoneNumber(attempt.sender_number);
  if (!txSender || txSender !== attSender) {
    flagAttemptMismatch(db, attempt.id, invoice, tx.id, 'SENDER_MISMATCH', `Sender mismatch (expected ${attSender}, SMS has ${txSender || 'none'})`);
    return { outcome: 'MANUAL_VERIFICATION_PENDING', reason: 'Sender number mismatch; requires manual review' };
  }

  if (tx.amount_minor !== invoice.expected_amount_minor) {
    const isOver = tx.amount_minor > invoice.expected_amount_minor;
    flagAttemptMismatch(
      db,
      attempt.id,
      invoice,
      tx.id,
      isOver ? 'SMS_OVERPAYMENT' : 'SMS_UNDERPAYMENT',
      `Amount mismatch (expected ${invoice.expected_amount_minor}, SMS has ${tx.amount_minor})`
    );
    if (isOver && invoice.status !== 'OVERPAID') {
      transitionInvoiceStatus(db, {
        invoiceId: invoice.id,
        fromStatus: invoice.status,
        toStatus: 'OVERPAID',
        actorType: 'SYSTEM',
        reason: 'SMS amount exceeded expected invoice amount',
      });
      return { outcome: 'OVERPAID_MANUAL_REVIEW', reason: 'Overpayment detected; requires manual review' };
    }
    return { outcome: 'REJECTED_AMOUNT_MISMATCH', reason: 'Underpayment detected; partial payment is prohibited' };
  }

  if (tx.currency.toUpperCase() !== invoice.currency.toUpperCase()) {
    flagAttemptMismatch(db, attempt.id, invoice, tx.id, 'CURRENCY_MISMATCH', 'Currency mismatch');
    return { outcome: 'MANUAL_VERIFICATION_PENDING', reason: 'Currency mismatch' };
  }

  if (!ALLOWED_INCOMING_TX_TYPES.has(tx.tx_type) || !['RECEIVED', 'MATCHED'].includes(tx.tx_status)) {
    flagAttemptMismatch(db, attempt.id, invoice, tx.id, 'INVALID_TX_STATE', 'Transaction type or status invalid for settlement');
    return { outcome: 'MANUAL_VERIFICATION_PENDING', reason: 'Invalid transaction type/status' };
  }

  if (tx.fraud_score >= 70) {
    flagAttemptMismatch(db, attempt.id, invoice, tx.id, 'HIGH_FRAUD_SCORE', 'Transaction flagged for high fraud risk');
    return { outcome: 'MANUAL_VERIFICATION_PENDING', reason: 'Suspicious fraud indicators; held for manual review' };
  }

  const nowIso = new Date().toISOString();
  const txUpdate = db
    .prepare(
      `UPDATE transactions
       SET tx_status = 'VERIFIED',
           verification_status = 'AUTO_VERIFIED',
           invoice_id = ?,
           settled_invoice_id = ?,
           updated_at = ?
       WHERE id = ? AND settled_invoice_id IS NULL`
    )
    .run(invoice.id, invoice.id, nowIso, tx.id);

  if (txUpdate.changes !== 1) {
    throw new Error('Concurrent settlement conflict detected');
  }

  db.prepare(
    `UPDATE payment_attempts
     SET status = 'PAID', payment_status = 'SUCCESSFUL', matched_transaction_id = ?, reviewed_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(tx.id, nowIso, nowIso, attempt.id);

  db.prepare(
    `UPDATE payment_attempts
     SET status = 'REJECTED',
         payment_status = 'REJECTED',
         review_reason = COALESCE(review_reason, 'Superseded after invoice settlement'),
         updated_at = ?
     WHERE invoice_id = ? AND id != ? AND status IN ('AUTO_VERIFICATION_PENDING', 'MANUAL_VERIFICATION_PENDING', 'OVERPAID')`
  ).run(nowIso, invoice.id, attempt.id);

  transitionInvoiceStatus(db, {
    invoiceId: invoice.id,
    fromStatus: invoice.status,
    toStatus: 'PAID',
    actorType: 'SYSTEM',
    reason: 'Automatic verification passed (Sender + TxID + Full Amount + Account + Uniqueness)',
    settledTransactionId: tx.id,
    metadata: { transactionId: tx.id, externalTxId: tx.external_tx_id },
  });

  writeAuditLog(db, {
    businessId: invoice.business_id,
    actorType: 'SYSTEM',
    action: 'PAYMENT_AUTO_VERIFIED',
    resourceType: 'INVOICE',
    resourceId: invoice.id,
    newState: {
      status: 'PAID',
      transactionId: tx.id,
      externalTxId: tx.external_tx_id,
      amountMinor: tx.amount_minor,
    },
  });

  enqueueWebhookEvent(db, {
    businessId: invoice.business_id,
    integrationId: invoice.integration_id,
    eventId: generateId('evt'),
    eventType: 'invoice.paid',
    data: {
      invoiceId: invoice.id,
      invoiceRef: invoice.invoice_ref,
      status: 'PAID',
      verificationMode: 'AUTO',
      transactionId: tx.id,
      externalTxId: tx.external_tx_id,
      amountMinor: tx.amount_minor,
      currency: tx.currency,
      paidAt: nowIso,
    },
  });

  return { outcome: 'AUTO_PAID', reason: 'Payment automatically verified and settled' };
}

function flagAttemptMismatch(
  db: DbInstance,
  attemptId: string,
  invoice: { id: string; business_id: string; invoice_ref: string; status: InvoiceStatus },
  txId: string,
  alertType: string,
  reason: string
): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE payment_attempts
     SET status = 'MANUAL_VERIFICATION_PENDING', payment_status = 'REVIEW_REQUIRED',
         matched_transaction_id = ?, review_reason = ?, updated_at = ?
     WHERE id = ?`
  ).run(txId, reason, nowIso, attemptId);

  if (invoice.status === 'AUTO_VERIFICATION_PENDING' || invoice.status === 'UNPAID') {
    transitionInvoiceStatus(db, {
      invoiceId: invoice.id,
      fromStatus: invoice.status,
      toStatus: 'MANUAL_VERIFICATION_PENDING',
      actorType: 'SYSTEM',
      reason,
    });
  }

  if (alertType !== 'SENDER_MISMATCH') {
    db.prepare(
      `UPDATE transactions
       SET tx_status = 'MANUAL_REVIEW', verification_status = 'FLAGGED', fraud_score = fraud_score + 25, updated_at = ?
       WHERE id = ?`
    ).run(nowIso, txId);
  }

  createSecurityAlert(db, {
    businessId: invoice.business_id,
    alertType,
    severity: 'MEDIUM',
    title: `${alertType} on invoice ${invoice.invoice_ref}`,
    details: { invoiceId: invoice.id, transactionId: txId, reason },
  });
}
