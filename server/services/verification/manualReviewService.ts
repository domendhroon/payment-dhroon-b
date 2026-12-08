import { DbInstance, withImmediateTransaction } from '../../db/database.js';
import { InvoiceStatus, PaymentChannel } from '../../db/types.js';
import { generateId, normalizeTxId } from '../../utils/crypto.js';
import { writeAuditLog } from '../auditService.js';
import { enqueueWebhookEvent } from '../webhookService.js';
import { transitionInvoiceStatus } from './invoiceTransitions.js';

export function manualReviewPaymentAttempt(
  db: DbInstance,
  params: {
    attemptId: string;
    businessId?: string | null;
    action: 'CONFIRM' | 'REJECT';
    adminUserId: string;
    reason: string;
    transactionId?: string | null;
  }
) {
  return withImmediateTransaction(db, () => {
    if (!params.reason || params.reason.trim().length < 3) {
      throw new Error('Verification reason is required');
    }

    const attempt = db
      .prepare('SELECT * FROM payment_attempts WHERE id = ?')
      .get(params.attemptId) as
      | {
          id: string;
          invoice_id: string;
          business_id: string;
          provider_id: string;
          submitted_tx_id: string | null;
          submitted_amount_minor: number;
          status: string;
          matched_transaction_id: string | null;
        }
      | undefined;

    if (!attempt) {
      throw new Error('Payment attempt not found');
    }
    if (params.businessId && attempt.business_id !== params.businessId) {
      throw new Error('TENANT_FORBIDDEN');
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
      status: InvoiceStatus;
    };

    if (['PAID', 'REJECTED', 'EXPIRED', 'REVERSED'].includes(invoice.status)) {
      throw new Error(`Cannot review invoice in ${invoice.status} state`);
    }

    const nowIso = new Date().toISOString();

    if (params.action === 'REJECT') {
      db.prepare(
        `UPDATE payment_attempts
         SET status = 'REJECTED', payment_status = 'REJECTED', reviewed_by = ?, review_reason = ?, reviewed_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(params.adminUserId, params.reason, nowIso, nowIso, attempt.id);

      transitionInvoiceStatus(db, {
        invoiceId: invoice.id,
        fromStatus: invoice.status,
        toStatus: 'REJECTED',
        actorType: 'USER',
        actorId: params.adminUserId,
        reason: params.reason,
      });

      writeAuditLog(db, {
        businessId: invoice.business_id,
        actorType: 'USER',
        actorId: params.adminUserId,
        action: 'MANUAL_PAYMENT_REJECTED',
        resourceType: 'PAYMENT_ATTEMPT',
        resourceId: attempt.id,
        previousState: { invoiceStatus: invoice.status, attemptStatus: attempt.status },
        newState: { invoiceStatus: 'REJECTED', paymentStatus: 'REJECTED', attemptStatus: 'REJECTED', reason: params.reason },
      });

      enqueueWebhookEvent(db, {
        businessId: invoice.business_id,
        integrationId: invoice.integration_id,
        eventId: generateId('evt'),
        eventType: 'invoice.rejected',
        data: {
          invoiceId: invoice.id,
          invoiceRef: invoice.invoice_ref,
          status: 'REJECTED',
          paymentStatus: 'REJECTED',
          reason: params.reason,
        },
      });

      return {
        invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id),
        attempt: db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(attempt.id),
      };
    }

    if (attempt.submitted_tx_id) {
      const normalizedManualTxId = normalizeTxId(attempt.submitted_tx_id);
      const settledElsewhere = db
        .prepare(
          `SELECT id FROM transactions
           WHERE business_id = ? AND provider_id = ? AND external_tx_id = ? AND settled_invoice_id IS NOT NULL AND settled_invoice_id != ?
           LIMIT 1`
        )
        .get(invoice.business_id, attempt.provider_id, normalizedManualTxId, invoice.id);
      const paidAttemptElsewhere = db
        .prepare(
          `SELECT id FROM payment_attempts
           WHERE business_id = ? AND provider_id = ? AND submitted_tx_id = ? AND invoice_id != ? AND status = 'PAID'
           LIMIT 1`
        )
        .get(invoice.business_id, attempt.provider_id, normalizedManualTxId, invoice.id);
      if (settledElsewhere || paidAttemptElsewhere) {
        throw new Error('Transaction ID has already been used to settle another invoice');
      }
    }

    const evidenceTxId = params.transactionId || attempt.matched_transaction_id;
    if (evidenceTxId) {
      const tx = db
        .prepare('SELECT * FROM transactions WHERE id = ? AND business_id = ?')
        .get(evidenceTxId, invoice.business_id) as
        | { id: string; settled_invoice_id: string | null; amount_minor: number; tx_direction: string }
        | undefined;
      if (!tx) {
        throw new Error('Linked transaction evidence not found in this business');
      }
      if (tx.tx_direction !== 'INCOMING') {
        throw new Error('Cannot confirm payment using outgoing transaction evidence');
      }
      if (tx.settled_invoice_id && tx.settled_invoice_id !== invoice.id) {
        throw new Error('Selected transaction already settled another invoice');
      }
      if (tx.amount_minor < invoice.expected_amount_minor) {
        throw new Error('Cannot confirm underpaid transaction under full-payment policy');
      }

      const txUpdate = db
        .prepare(
          `UPDATE transactions
           SET tx_status = 'VERIFIED', verification_status = 'MANUAL_VERIFIED',
               invoice_id = ?, settled_invoice_id = ?, updated_at = ?
           WHERE id = ? AND (settled_invoice_id IS NULL OR settled_invoice_id = ?)`
        )
        .run(invoice.id, invoice.id, nowIso, tx.id, invoice.id);
      if (txUpdate.changes !== 1) {
        throw new Error('Concurrent transaction settlement conflict detected');
      }
    }

    db.prepare(
      `UPDATE payment_attempts
       SET status = 'PAID', payment_status = 'SUCCESSFUL', matched_transaction_id = COALESCE(?, matched_transaction_id),
           reviewed_by = ?, review_reason = ?, reviewed_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(evidenceTxId ?? null, params.adminUserId, params.reason, nowIso, nowIso, attempt.id);

    db.prepare(
      `UPDATE payment_attempts
       SET status = 'REJECTED',
           payment_status = 'REJECTED',
           review_reason = COALESCE(review_reason, 'Superseded after manual confirmation'),
           updated_at = ?
       WHERE invoice_id = ? AND id != ? AND status IN ('AUTO_VERIFICATION_PENDING', 'MANUAL_VERIFICATION_PENDING', 'OVERPAID')`
    ).run(nowIso, invoice.id, attempt.id);

    transitionInvoiceStatus(db, {
      invoiceId: invoice.id,
      fromStatus: invoice.status,
      toStatus: 'PAID',
      actorType: 'USER',
      actorId: params.adminUserId,
      reason: params.reason,
      settledTransactionId: evidenceTxId ?? null,
    });

    writeAuditLog(db, {
      businessId: invoice.business_id,
      actorType: 'USER',
      actorId: params.adminUserId,
      action: 'MANUAL_PAYMENT_CONFIRMED',
      resourceType: 'PAYMENT_ATTEMPT',
      resourceId: attempt.id,
      previousState: { invoiceStatus: invoice.status, attemptStatus: attempt.status },
      newState: {
        invoiceStatus: 'PAID',
        attemptStatus: 'PAID',
        evidenceTransactionId: evidenceTxId ?? null,
        reason: params.reason,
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
        verificationMode: 'MANUAL',
        reviewedBy: params.adminUserId,
        transactionId: evidenceTxId ?? null,
        paidAt: nowIso,
      },
    });

    return {
      invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id),
      attempt: db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(attempt.id),
    };
  });
}

export function confirmCodInvoice(
  db: DbInstance,
  params: {
    invoiceId: string;
    businessId?: string | null;
    adminUserId: string;
    collectorRef: string;
    collectedAmountMinor: number;
    reason: string;
  }
) {
  return withImmediateTransaction(db, () => {
    const invoice = db
      .prepare('SELECT * FROM invoices WHERE id = ?')
      .get(params.invoiceId) as
      | {
          id: string;
          business_id: string;
          integration_id: string | null;
          invoice_ref: string;
          expected_amount_minor: number;
          payment_channel: PaymentChannel;
          status: InvoiceStatus;
        }
      | undefined;

    if (!invoice) throw new Error('Invoice not found');
    if (params.businessId && invoice.business_id !== params.businessId) {
      throw new Error('TENANT_FORBIDDEN');
    }
    if (invoice.payment_channel !== 'COD') {
      throw new Error('Only COD invoices can be confirmed via cash collection workflow');
    }
    if (['PAID', 'REJECTED', 'EXPIRED', 'REVERSED'].includes(invoice.status)) {
      throw new Error(`Cannot confirm COD invoice in ${invoice.status} state`);
    }
    if (params.collectedAmountMinor !== invoice.expected_amount_minor) {
      throw new Error('Collected cash must match full invoice amount');
    }

    const nowIso = new Date().toISOString();
    transitionInvoiceStatus(db, {
      invoiceId: invoice.id,
      fromStatus: invoice.status,
      toStatus: 'PAID',
      actorType: 'USER',
      actorId: params.adminUserId,
      reason: `COD cash collected (${params.collectorRef}): ${params.reason}`,
      metadata: { collectorRef: params.collectorRef },
    });

    writeAuditLog(db, {
      businessId: invoice.business_id,
      actorType: 'USER',
      actorId: params.adminUserId,
      action: 'COD_PAYMENT_CONFIRMED',
      resourceType: 'INVOICE',
      resourceId: invoice.id,
      newState: {
        status: 'PAID',
        collectorRef: params.collectorRef,
        collectedAmountMinor: params.collectedAmountMinor,
        reason: params.reason,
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
        verificationMode: 'COD',
        collectorRef: params.collectorRef,
        paidAt: nowIso,
      },
    });

    return db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id);
  });
}
