import { DbInstance } from '../../db/database.js';
import { InvoiceStatus, PaymentStatus } from '../../db/types.js';
import { generateId } from '../../utils/crypto.js';

export function mapInvoiceStatusToPaymentStatus(status: InvoiceStatus): PaymentStatus {
  if (status === 'PAID') return 'SUCCESSFUL';
  if (status === 'MANUAL_VERIFICATION_PENDING' || status === 'OVERPAID' || status === 'FAILED') {
    return 'REVIEW_REQUIRED';
  }
  if (status === 'REJECTED' || status === 'EXPIRED' || status === 'REVERSED') {
    return 'REJECTED';
  }
  return 'PENDING_VERIFICATION';
}

export const ALLOWED_INVOICE_TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
  UNPAID: [
    'VERIFICATION_PENDING',
    'AUTO_VERIFICATION_PENDING',
    'MANUAL_VERIFICATION_PENDING',
    'EXPIRED',
    'FAILED',
    'REJECTED',
  ],
  VERIFICATION_PENDING: [
    'AUTO_VERIFICATION_PENDING',
    'MANUAL_VERIFICATION_PENDING',
    'PAID',
    'OVERPAID',
    'FAILED',
    'REJECTED',
    'EXPIRED',
  ],
  AUTO_VERIFICATION_PENDING: [
    'PAID',
    'MANUAL_VERIFICATION_PENDING',
    'OVERPAID',
    'FAILED',
    'REJECTED',
    'EXPIRED',
  ],
  MANUAL_VERIFICATION_PENDING: [
    'AUTO_VERIFICATION_PENDING',
    'PAID',
    'OVERPAID',
    'FAILED',
    'REJECTED',
    'EXPIRED',
  ],
  PAID: ['REVERSED'],
  FAILED: ['AUTO_VERIFICATION_PENDING', 'MANUAL_VERIFICATION_PENDING', 'EXPIRED', 'REJECTED'],
  REJECTED: [],
  EXPIRED: [],
  OVERPAID: ['PAID', 'REJECTED', 'REVERSED'],
  REVERSED: [],
};

export const ALLOWED_INCOMING_TX_TYPES = new Set([
  'SEND_MONEY_RECEIVED',
  'CASH_IN',
  'PAYMENT_RECEIVED',
  'BANK_CREDIT',
  'QR_PAYMENT',
]);

export function assertValidInvoiceTransition(from: InvoiceStatus, to: InvoiceStatus): void {
  if (from === to) return;
  const allowed = ALLOWED_INVOICE_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw new Error(`Invalid invoice status transition: ${from} -> ${to}`);
  }
}

export function transitionInvoiceStatus(
  db: DbInstance,
  params: {
    invoiceId: string;
    fromStatus: InvoiceStatus;
    toStatus: InvoiceStatus;
    actorType: 'USER' | 'DEVICE' | 'INTEGRATION' | 'SYSTEM';
    actorId?: string | null;
    reason?: string;
    metadata?: Record<string, unknown>;
    settledTransactionId?: string | null;
  }
): void {
  assertValidInvoiceTransition(params.fromStatus, params.toStatus);
  const nowIso = new Date().toISOString();
  const paymentStatus = mapInvoiceStatusToPaymentStatus(params.toStatus);

  if (params.toStatus === 'PAID') {
    db.prepare(
      `UPDATE invoices
       SET status = ?, payment_status = ?, paid_at = ?, settled_transaction_id = COALESCE(?, settled_transaction_id), updated_at = ?
       WHERE id = ?`
    ).run(params.toStatus, paymentStatus, nowIso, params.settledTransactionId ?? null, nowIso, params.invoiceId);
  } else {
    db.prepare(`UPDATE invoices SET status = ?, payment_status = ?, updated_at = ? WHERE id = ?`).run(
      params.toStatus,
      paymentStatus,
      nowIso,
      params.invoiceId
    );
  }

  db.prepare(
    `INSERT INTO invoice_status_history (
      id, invoice_id, from_status, to_status, actor_type, actor_id, reason, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    generateId('ish'),
    params.invoiceId,
    params.fromStatus,
    params.toStatus,
    params.actorType,
    params.actorId ?? null,
    params.reason ?? null,
    JSON.stringify(params.metadata ?? {})
  );
}
