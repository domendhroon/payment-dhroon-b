import { Router } from 'express';
import { z } from 'zod';
import { getDb, withImmediateTransaction } from '../../db/database.js';
import { InvoiceStatus } from '../../db/types.js';
import { enforceBusinessAccess, requirePermission } from '../../middleware/auth.js';
import { writeAuditLog } from '../../services/auditService.js';
import { manualReviewPaymentAttempt, transitionInvoiceStatus } from '../../services/verificationEngine.js';
import { decryptSecret, generateId } from '../../utils/crypto.js';
import { getTenantWhereClause } from './adminShared.js';

export const transactionsAndReviewRoutes = Router();

transactionsAndReviewRoutes.get('/transactions', requirePermission('transaction:read'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 't.business_id');
  if (!scope.ok) return;

  const filters: string[] = [scope.sql];
  const params: string[] = [...scope.params];

  if (req.query.providerCode) {
    filters.push('p.code = ?');
    params.push(String(req.query.providerCode).toUpperCase());
  }
  if (req.query.receivingAccountId) {
    filters.push('t.receiving_account_id = ?');
    params.push(String(req.query.receivingAccountId));
  }
  if (req.query.q) {
    filters.push('(t.external_tx_id LIKE ? OR t.sender_number LIKE ?)');
    const q = `%${String(req.query.q).trim()}%`;
    params.push(q, q);
  }
  if (req.query.fromDate) {
    filters.push('t.tx_timestamp >= ?');
    params.push(String(req.query.fromDate));
  }
  if (req.query.toDate) {
    filters.push('t.tx_timestamp <= ?');
    params.push(String(req.query.toDate));
  }

  const transactions = db
    .prepare(
      `SELECT t.*, p.code as provider_code, p.name as provider_name,
              ra.account_number as receiving_account_number, b.name as business_name
       FROM transactions t
       JOIN payment_providers p ON p.id = t.provider_id
       JOIN receiving_accounts ra ON ra.id = t.receiving_account_id
       JOIN businesses b ON b.id = t.business_id
       WHERE ${filters.join(' AND ')}
       ORDER BY t.created_at DESC, t.rowid DESC LIMIT 100`
    )
    .all(...params);

  res.json({ transactions });
});

transactionsAndReviewRoutes.get('/sms-events', requirePermission('transaction:read'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'se.business_id');
  if (!scope.ok) return;

  const filters: string[] = [scope.sql];
  const params: string[] = [...scope.params];

  if (req.query.status) {
    filters.push('se.status = ?');
    params.push(String(req.query.status).toUpperCase());
  }
  if (req.query.deviceId) {
    filters.push('se.device_id = ?');
    params.push(String(req.query.deviceId));
  }

  const rows = db
    .prepare(
      `SELECT se.id, se.device_id, se.business_id, se.provider_id, se.receiving_account_id,
              se.client_event_id, se.sender_address, se.raw_body_enc, se.parsed_json,
              se.received_at, se.captured_at, se.ingested_at, se.status, se.sync_status,
              se.is_delayed, se.retry_count, se.created_at,
              d.device_name, d.device_uid, b.name as business_name,
              p.code as provider_code, p.name as provider_name,
              ra.account_number as receiving_account_number
       FROM sms_events se
       JOIN android_devices d ON d.id = se.device_id
       JOIN businesses b ON b.id = se.business_id
       LEFT JOIN payment_providers p ON p.id = se.provider_id
       LEFT JOIN receiving_accounts ra ON ra.id = se.receiving_account_id
       WHERE ${filters.join(' AND ')}
       ORDER BY se.created_at DESC, se.rowid DESC LIMIT 100`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const smsEvents = rows.map((row) => {
    const { raw_body_enc, parsed_json, ...rest } = row;
    let parsed: Record<string, unknown> | null = null;
    if (typeof parsed_json === 'string' && parsed_json) {
      try {
        parsed = JSON.parse(parsed_json) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }

    let smsPreview: string | null = null;
    if (typeof raw_body_enc === 'string' && raw_body_enc) {
      try {
        const plain = decryptSecret(raw_body_enc).trim();
        if (/\b(otp|pin|verification\s*code|passcode)\b/i.test(plain)) {
          smsPreview = '[Redacted: possible OTP/PIN message]';
        } else {
          smsPreview = plain.length > 240 ? `${plain.slice(0, 240)}...` : plain;
        }
      } catch {
        smsPreview = null;
      }
    }

    return {
      ...rest,
      parsed,
      sms_preview: smsPreview,
    };
  });

  res.json({ smsEvents });
});

transactionsAndReviewRoutes.post('/transactions/:id/adjust', requirePermission('transaction:adjust'), (req, res) => {
  const schema = z.object({
    adjustmentType: z.enum(['REVERSAL', 'DISPUTE_HOLD', 'MANUAL_CORRECTION']),
    reason: z.string().min(5).max(300),
    newStatus: z.enum(['REVERSED', 'MANUAL_REVIEW', 'REJECTED']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; tx_status: string; settled_invoice_id: string | null }
    | undefined;
  if (!tx) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Transaction not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, tx.business_id);
  if (!access.allowed) return;

  withImmediateTransaction(db, () => {
    db.prepare(`UPDATE transactions SET tx_status = ?, updated_at = datetime('now') WHERE id = ?`).run(
      parsed.data.newStatus,
      tx.id
    );
    db.prepare(
      `INSERT INTO transaction_adjustments (
        id, transaction_id, business_id, adjustment_type, reason, previous_status, new_status, actor_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      generateId('adj'),
      tx.id,
      tx.business_id,
      parsed.data.adjustmentType,
      parsed.data.reason,
      tx.tx_status,
      parsed.data.newStatus,
      req.authUser!.id
    );

    if (parsed.data.newStatus === 'REVERSED' && tx.settled_invoice_id) {
      const inv = db.prepare('SELECT id, status FROM invoices WHERE id = ?').get(tx.settled_invoice_id) as
        | { id: string; status: InvoiceStatus }
        | undefined;
      if (inv && inv.status === 'PAID') {
        transitionInvoiceStatus(db, {
          invoiceId: inv.id,
          fromStatus: inv.status,
          toStatus: 'REVERSED',
          actorType: 'USER',
          actorId: req.authUser!.id,
          reason: parsed.data.reason,
        });
      }
    }

    writeAuditLog(db, {
      businessId: tx.business_id,
      actorType: 'USER',
      actorId: req.authUser!.id,
      action: 'TRANSACTION_ADJUSTED',
      resourceType: 'TRANSACTION',
      resourceId: tx.id,
      previousState: { txStatus: tx.tx_status },
      newState: { txStatus: parsed.data.newStatus, reason: parsed.data.reason },
    });
  });

  res.json({ transaction: db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) });
});

transactionsAndReviewRoutes.get('/verifications/pending', requirePermission('transaction:read'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'pa.business_id');
  if (!scope.ok) return;

  const attempts = db
    .prepare(
      `SELECT pa.*, i.invoice_ref, i.expected_amount_minor, i.currency, i.status as invoice_status,
              i.business_ref, p.code as provider_code, p.name as provider_name, b.name as business_name
       FROM payment_attempts pa
       JOIN invoices i ON i.id = pa.invoice_id
       JOIN payment_providers p ON p.id = pa.provider_id
       JOIN businesses b ON b.id = pa.business_id
       WHERE ${scope.sql}
         AND pa.status IN ('MANUAL_VERIFICATION_PENDING', 'OVERPAID')
         AND i.status IN ('MANUAL_VERIFICATION_PENDING', 'OVERPAID')
       ORDER BY pa.created_at ASC, pa.rowid ASC`
    )
    .all(...scope.params) as Array<Record<string, unknown>>;

  const candidateStmt = db.prepare(
    `SELECT id, sender_number, external_tx_id, amount_minor, tx_type, tx_status, fraud_score, tx_timestamp
     FROM transactions
     WHERE business_id = ? AND provider_id = ? AND settled_invoice_id IS NULL
     ORDER BY created_at DESC, rowid DESC LIMIT 10`
  );

  const enriched = attempts.map((a) => ({
    ...a,
    candidateTransactions: candidateStmt.all(a.business_id, a.provider_id),
  }));

  res.json({ pendingVerifications: enriched });
});

transactionsAndReviewRoutes.post('/verifications/:attemptId/confirm', requirePermission('verification:manual_approve'), (req, res) => {
  const schema = z.object({
    reason: z.string().min(3).max(300),
    transactionId: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const attempt = db.prepare('SELECT business_id FROM payment_attempts WHERE id = ?').get(req.params.attemptId) as
    | { business_id: string }
    | undefined;
  if (!attempt) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Payment attempt not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, attempt.business_id);
  if (!access.allowed) return;

  try {
    const result = manualReviewPaymentAttempt(db, {
      attemptId: req.params.attemptId,
      businessId: req.authUser!.isSuperAdmin ? null : attempt.business_id,
      action: 'CONFIRM',
      adminUserId: req.authUser!.id,
      reason: parsed.data.reason,
      transactionId: parsed.data.transactionId,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: 'CONFIRM_FAILED', message: err instanceof Error ? err.message : 'Failed' });
  }
});

transactionsAndReviewRoutes.post('/verifications/:attemptId/reject', requirePermission('verification:manual_approve'), (req, res) => {
  const schema = z.object({
    reason: z.string().min(3).max(300),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const attempt = db.prepare('SELECT business_id FROM payment_attempts WHERE id = ?').get(req.params.attemptId) as
    | { business_id: string }
    | undefined;
  if (!attempt) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Payment attempt not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, attempt.business_id);
  if (!access.allowed) return;

  try {
    const result = manualReviewPaymentAttempt(db, {
      attemptId: req.params.attemptId,
      businessId: req.authUser!.isSuperAdmin ? null : attempt.business_id,
      action: 'REJECT',
      adminUserId: req.authUser!.id,
      reason: parsed.data.reason,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: 'REJECT_FAILED', message: err instanceof Error ? err.message : 'Failed' });
  }
});
