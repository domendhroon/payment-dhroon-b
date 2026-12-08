import { Router } from 'express';
import { z } from 'zod';
import { getDb, withImmediateTransaction } from '../../db/database.js';
import { InvoiceStatus } from '../../db/types.js';
import { enforceBusinessAccess, requirePermission } from '../../middleware/auth.js';
import { writeAuditLog } from '../../services/auditService.js';
import {
  confirmCodInvoice,
  createInvoice,
  submitPaymentAttempt,
  transitionInvoiceStatus,
} from '../../services/verificationEngine.js';
import { enqueueWebhookEvent } from '../../services/webhookService.js';
import { generateId } from '../../utils/crypto.js';
import { buildCheckoutUrls } from '../checkoutRoutes.js';
import { getTenantWhereClause } from './adminShared.js';

export const invoicesRoutes = Router();

invoicesRoutes.get('/invoices', requirePermission('invoice:read'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'i.business_id');
  if (!scope.ok) return;

  const statusFilter = (req.query.status as string | undefined)?.trim();
  const statusClause = statusFilter ? 'AND i.status = ?' : '';
  const params = statusFilter ? [...scope.params, statusFilter] : scope.params;

  const invoices = (
    db
      .prepare(
        `SELECT i.*, b.name as business_name, p.code as provider_code, p.name as provider_name,
                ra.account_number as receiving_account_number
         FROM invoices i
         JOIN businesses b ON b.id = i.business_id
         LEFT JOIN payment_providers p ON p.id = i.provider_id
         LEFT JOIN receiving_accounts ra ON ra.id = i.receiving_account_id
         WHERE ${scope.sql} ${statusClause}
         ORDER BY i.created_at DESC, i.rowid DESC LIMIT 100`
      )
      .all(...params) as Array<Record<string, unknown>>
  ).map((inv) => {
    const urls = buildCheckoutUrls(
      String(inv.invoice_ref),
      req.get('host'),
      req.protocol
    );
    return {
      ...inv,
      checkoutPath: urls.checkoutPath,
      checkoutUrl: urls.checkoutUrl,
    };
  });

  res.json({ invoices });
});

invoicesRoutes.post('/invoices', requirePermission('invoice:write'), (req, res) => {
  const schema = z.object({
    businessId: z.string().min(2),
    businessRef: z.string().min(1).max(120),
    externalRef: z.string().max(120).optional(),
    customerRef: z.string().max(120).optional(),
    expectedAmountMinor: z.number().int().positive(),
    currency: z.string().length(3).optional(),
    providerCode: z.string().optional(),
    receivingAccountId: z.string().optional(),
    paymentChannel: z.enum(['MFS_TRANSFER', 'BANK_TRANSFER', 'COD']).optional(),
    idempotencyKey: z.string().optional(),
    expiresInSeconds: z.number().int().min(60).max(7 * 86400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const access = enforceBusinessAccess(req, res, parsed.data.businessId);
  if (!access.allowed) return;

  try {
    const db = getDb();
    const result = createInvoice(db, {
      ...parsed.data,
      providerCode: parsed.data.providerCode?.trim() || undefined,
      actorType: 'USER',
      actorId: req.authUser!.id,
    });
    const urls = buildCheckoutUrls(
      String(result.invoice.invoice_ref),
      req.get('host'),
      req.protocol
    );
    res.status(result.idempotentReplay ? 200 : 201).json({
      ...result,
      checkoutPath: urls.checkoutPath,
      checkoutUrl: urls.checkoutUrl,
    });
  } catch (err) {
    res.status(400).json({ error: 'INVOICE_ERROR', message: err instanceof Error ? err.message : 'Failed' });
  }
});

invoicesRoutes.get('/invoices/:id', requirePermission('invoice:read'), (req, res) => {
  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ? OR invoice_ref = ?').get(
    req.params.id,
    req.params.id
  ) as { id: string; business_id: string } | undefined;
  if (!invoice) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Invoice not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, invoice.business_id);
  if (!access.allowed) return;

  const history = db
    .prepare('SELECT * FROM invoice_status_history WHERE invoice_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(invoice.id);
  const attempts = db
    .prepare('SELECT * FROM payment_attempts WHERE invoice_id = ? ORDER BY created_at DESC, rowid DESC')
    .all(invoice.id);

  res.json({ invoice, history, attempts });
});

invoicesRoutes.post('/invoices/:id/attempts', requirePermission('invoice:write'), (req, res) => {
  const schema = z.object({
    providerCode: z.string().min(2),
    receivingAccountId: z.string().optional(),
    senderNumber: z.string().min(6),
    submittedTxId: z.string().nullable().optional(),
    submittedAmountMinor: z.number().int().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const invoice = db.prepare('SELECT id, business_id FROM invoices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string }
    | undefined;
  if (!invoice) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Invoice not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, invoice.business_id);
  if (!access.allowed) return;

  try {
    const result = submitPaymentAttempt(db, {
      invoiceId: invoice.id,
      businessId: invoice.business_id,
      providerCode: parsed.data.providerCode,
      receivingAccountId: parsed.data.receivingAccountId,
      senderNumber: parsed.data.senderNumber,
      submittedTxId: parsed.data.submittedTxId,
      submittedAmountMinor: parsed.data.submittedAmountMinor,
      actorType: 'USER',
      actorId: req.authUser!.id,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: 'ATTEMPT_ERROR', message: err instanceof Error ? err.message : 'Failed' });
  }
});

invoicesRoutes.post('/invoices/:id/cancel', requirePermission('invoice:write'), (req, res) => {
  const schema = z.object({ reason: z.string().min(3).max(240).default('Cancelled by administrator') });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; integration_id: string | null; invoice_ref: string; status: InvoiceStatus }
    | undefined;
  if (!invoice) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Invoice not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, invoice.business_id);
  if (!access.allowed) return;

  try {
    withImmediateTransaction(db, () => {
      transitionInvoiceStatus(db, {
        invoiceId: invoice.id,
        fromStatus: invoice.status,
        toStatus: 'REJECTED',
        actorType: 'USER',
        actorId: req.authUser!.id,
        reason: parsed.data.reason,
      });
      writeAuditLog(db, {
        businessId: invoice.business_id,
        actorType: 'USER',
        actorId: req.authUser!.id,
        action: 'INVOICE_CANCELLED',
        resourceType: 'INVOICE',
        resourceId: invoice.id,
        previousState: { status: invoice.status },
        newState: { status: 'REJECTED', reason: parsed.data.reason },
      });
      enqueueWebhookEvent(db, {
        businessId: invoice.business_id,
        integrationId: invoice.integration_id,
        eventId: generateId('evt'),
        eventType: 'invoice.rejected',
        data: { invoiceId: invoice.id, invoiceRef: invoice.invoice_ref, status: 'REJECTED', reason: parsed.data.reason },
      });
    });
    res.json({ ok: true, status: 'REJECTED' });
  } catch (err) {
    res.status(400).json({ error: 'CANCEL_FAILED', message: err instanceof Error ? err.message : 'Failed' });
  }
});

invoicesRoutes.post('/invoices/:id/cod-confirm', requirePermission('verification:manual_approve'), (req, res) => {
  const schema = z.object({
    collectorRef: z.string().min(2).max(120),
    collectedAmountMinor: z.number().int().positive(),
    reason: z.string().min(3).max(240),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const invoiceRow = db.prepare('SELECT id, business_id FROM invoices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string }
    | undefined;
  if (!invoiceRow) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Invoice not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, invoiceRow.business_id);
  if (!access.allowed) return;

  try {
    const invoice = confirmCodInvoice(db, {
      invoiceId: req.params.id,
      businessId: invoiceRow.business_id,
      adminUserId: req.authUser!.id,
      collectorRef: parsed.data.collectorRef,
      collectedAmountMinor: parsed.data.collectedAmountMinor,
      reason: parsed.data.reason,
    });
    res.json({ invoice });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed';
    res.status(msg === 'TENANT_FORBIDDEN' ? 403 : 400).json({ error: msg, message: msg });
  }
});

invoicesRoutes.post('/invoices/expire-overdue', requirePermission('invoice:write'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'business_id');
  if (!scope.ok) return;

  const nowIso = new Date().toISOString();
  const overdue = db
    .prepare(
      `SELECT id, business_id, integration_id, invoice_ref, status
       FROM invoices
       WHERE ${scope.sql}
         AND status IN ('UNPAID', 'VERIFICATION_PENDING', 'AUTO_VERIFICATION_PENDING', 'MANUAL_VERIFICATION_PENDING')
         AND expires_at <= ?`
    )
    .all(...scope.params, nowIso) as Array<{
    id: string;
    business_id: string;
    integration_id: string | null;
    invoice_ref: string;
    status: InvoiceStatus;
  }>;

  let expiredCount = 0;
  withImmediateTransaction(db, () => {
    for (const inv of overdue) {
      transitionInvoiceStatus(db, {
        invoiceId: inv.id,
        fromStatus: inv.status,
        toStatus: 'EXPIRED',
        actorType: 'SYSTEM',
        reason: 'Automated expiration sweep',
      });
      enqueueWebhookEvent(db, {
        businessId: inv.business_id,
        integrationId: inv.integration_id,
        eventId: generateId('evt'),
        eventType: 'invoice.expired',
        data: { invoiceId: inv.id, invoiceRef: inv.invoice_ref, status: 'EXPIRED' },
      });
      expiredCount += 1;
    }
  });

  res.json({ expiredCount });
});
