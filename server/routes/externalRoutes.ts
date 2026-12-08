import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/database.js';
import { requireIntegrationApiKey } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { writeAuditLog } from '../services/auditService.js';
import { createInvoice, submitPaymentAttempt } from '../services/verificationEngine.js';
import { buildCheckoutUrls } from './checkoutRoutes.js';
import {
  encryptSecret,
  generateRandomToken,
  normalizeTxId,
  validateWebhookUrl,
} from '../utils/crypto.js';

export const externalRoutes = Router();

const extLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 180,
  keyPrefix: 'ext',
});

externalRoutes.use(extLimiter);
externalRoutes.use(requireIntegrationApiKey);

const createInvoiceSchema = z.object({
  businessRef: z.string().min(1).max(120),
  externalRef: z.string().max(120).optional(),
  customerRef: z.string().max(120).optional(),
  expectedAmountMinor: z.number().int().positive().max(1_000_000_000),
  currency: z.string().length(3).optional(),
  providerCode: z.string().max(40).optional(),
  receivingAccountId: z.string().max(80).optional(),
  paymentChannel: z.enum(['MFS_TRANSFER', 'BANK_TRANSFER', 'COD']).optional(),
  idempotencyKey: z.string().min(4).max(128).optional(),
  expiresInSeconds: z.number().int().min(60).max(7 * 86400).optional(),
});

// POST /api/v1/integrations/ext/invoices
externalRoutes.post('/invoices', (req, res) => {
  const parsed = createInvoiceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const headerIdem = (req.headers['idempotency-key'] as string | undefined)?.trim();
  const idempotencyKey = headerIdem || parsed.data.idempotencyKey || null;

  try {
    const db = getDb();
    const result = createInvoice(db, {
      businessId: req.authIntegration!.businessId,
      integrationId: req.authIntegration!.id,
      businessRef: parsed.data.businessRef,
      externalRef: parsed.data.externalRef,
      customerRef: parsed.data.customerRef,
      expectedAmountMinor: parsed.data.expectedAmountMinor,
      currency: parsed.data.currency,
      providerCode: parsed.data.providerCode,
      receivingAccountId: parsed.data.receivingAccountId,
      paymentChannel: parsed.data.paymentChannel,
      idempotencyKey,
      expiresInSeconds: parsed.data.expiresInSeconds,
      actorType: 'INTEGRATION',
      actorId: req.authIntegration!.id,
    });

    const urls = buildCheckoutUrls(
      String(result.invoice.invoice_ref),
      req.get('host'),
      req.protocol
    );

    res.status(result.idempotentReplay ? 200 : 201).json({
      idempotentReplay: result.idempotentReplay,
      invoice: result.invoice,
      checkoutPath: urls.checkoutPath,
      checkoutUrl: urls.checkoutUrl,
    });
  } catch (err) {
    res.status(400).json({
      error: 'INVOICE_CREATION_FAILED',
      message: err instanceof Error ? err.message : 'Unable to create invoice',
    });
  }
});

// GET /api/v1/integrations/ext/invoices/:invoiceRef
externalRoutes.get('/invoices/:invoiceRef', (req, res) => {
  const db = getDb();
  const invoice = db
    .prepare('SELECT * FROM invoices WHERE (invoice_ref = ? OR id = ?) AND business_id = ?')
    .get(req.params.invoiceRef, req.params.invoiceRef, req.authIntegration!.businessId) as
    | { id: string }
    | undefined;

  if (!invoice) {
    res.status(404).json({ error: 'INVOICE_NOT_FOUND', message: 'Invoice not found for this business' });
    return;
  }

  const attempts = db
    .prepare(
      `SELECT id, provider_id, sender_number, submitted_tx_id, submitted_amount_minor,
              attempt_mode, status, review_reason, created_at
       FROM payment_attempts WHERE invoice_id = ? ORDER BY created_at DESC, rowid DESC`
    )
    .all(invoice.id);

  res.json({ invoice, attempts });
});

// POST /api/v1/integrations/ext/invoices/:invoiceRef/attempts
externalRoutes.post('/invoices/:invoiceRef/attempts', (req, res) => {
  const schema = z.object({
    providerCode: z.string().min(2).max(40),
    receivingAccountId: z.string().max(80).optional(),
    senderNumber: z.string().min(6).max(32),
    submittedTxId: z.string().max(64).nullable().optional(),
    submittedAmountMinor: z.number().int().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const invoice = db
    .prepare('SELECT id FROM invoices WHERE (invoice_ref = ? OR id = ?) AND business_id = ?')
    .get(req.params.invoiceRef, req.params.invoiceRef, req.authIntegration!.businessId) as
    | { id: string }
    | undefined;

  if (!invoice) {
    res.status(404).json({ error: 'INVOICE_NOT_FOUND', message: 'Invoice not found' });
    return;
  }

  try {
    const result = submitPaymentAttempt(db, {
      invoiceId: invoice.id,
      businessId: req.authIntegration!.businessId,
      providerCode: parsed.data.providerCode,
      receivingAccountId: parsed.data.receivingAccountId,
      senderNumber: parsed.data.senderNumber,
      submittedTxId: parsed.data.submittedTxId,
      submittedAmountMinor: parsed.data.submittedAmountMinor,
      actorType: 'INTEGRATION',
      actorId: req.authIntegration!.id,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({
      error: 'PAYMENT_ATTEMPT_FAILED',
      message: err instanceof Error ? err.message : 'Unable to process payment attempt',
    });
  }
});

// GET /api/v1/integrations/ext/invoices/:invoiceRef/status
externalRoutes.get('/invoices/:invoiceRef/status', (req, res) => {
  const db = getDb();
  const invoice = db
    .prepare(
      `SELECT id, invoice_ref, business_ref, expected_amount_minor, currency, status, payment_status,
              paid_at, expires_at, settled_transaction_id
       FROM invoices
       WHERE (invoice_ref = ? OR id = ?) AND business_id = ?`
    )
    .get(req.params.invoiceRef, req.params.invoiceRef, req.authIntegration!.businessId);

  if (!invoice) {
    res.status(404).json({ error: 'INVOICE_NOT_FOUND', message: 'Invoice not found' });
    return;
  }
  res.json(invoice);
});

// GET /api/v1/integrations/ext/transactions/:txId
externalRoutes.get('/transactions/:txId', (req, res) => {
  const db = getDb();
  const cleaned = normalizeTxId(req.params.txId);
  const tx = db
    .prepare(
      `SELECT id, provider_id, receiving_account_id, sender_number, external_tx_id,
              amount_minor, currency, tx_type, tx_status, verification_status,
              settled_invoice_id, tx_timestamp
       FROM transactions
       WHERE business_id = ? AND (id = ? OR external_tx_id = ?)`
    )
    .get(req.authIntegration!.businessId, req.params.txId, cleaned);

  if (!tx) {
    res.status(404).json({ error: 'TRANSACTION_NOT_FOUND', message: 'Transaction not found for this business' });
    return;
  }
  res.json({ transaction: tx });
});

// PUT /api/v1/integrations/ext/webhook
externalRoutes.put('/webhook', (req, res) => {
  const schema = z.object({
    webhookUrl: z.string().url().max(512),
    allowedEvents: z.array(z.string().max(64)).min(1).max(20).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const check = validateWebhookUrl(parsed.data.webhookUrl);
  if (!check.valid) {
    res.status(400).json({ error: 'INVALID_WEBHOOK_URL', message: check.reason });
    return;
  }

  const db = getDb();
  db.prepare(
    `UPDATE integrations
     SET webhook_url = ?,
         allowed_events_json = COALESCE(?, allowed_events_json),
         updated_at = datetime('now')
     WHERE id = ? AND business_id = ?`
  ).run(
    parsed.data.webhookUrl,
    parsed.data.allowedEvents ? JSON.stringify(parsed.data.allowedEvents) : null,
    req.authIntegration!.id,
    req.authIntegration!.businessId
  );

  writeAuditLog(db, {
    businessId: req.authIntegration!.businessId,
    actorType: 'INTEGRATION',
    actorId: req.authIntegration!.id,
    action: 'WEBHOOK_CONFIG_UPDATED',
    resourceType: 'INTEGRATION',
    resourceId: req.authIntegration!.id,
    newState: { webhookUrl: parsed.data.webhookUrl },
  });

  res.json({ ok: true, webhookUrl: parsed.data.webhookUrl });
});

// POST /api/v1/integrations/ext/webhook/rotate-secret
externalRoutes.post('/webhook/rotate-secret', (req, res) => {
  const db = getDb();
  const current = db
    .prepare('SELECT webhook_secret_enc FROM integrations WHERE id = ?')
    .get(req.authIntegration!.id) as { webhook_secret_enc: string | null } | undefined;

  const newSecret = `whsec_${generateRandomToken(24)}`;
  db.prepare(
    `UPDATE integrations
     SET webhook_secret_prev_enc = ?,
         webhook_secret_enc = ?,
         webhook_secret_rotated_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(current?.webhook_secret_enc ?? null, encryptSecret(newSecret), req.authIntegration!.id);

  writeAuditLog(db, {
    businessId: req.authIntegration!.businessId,
    actorType: 'INTEGRATION',
    actorId: req.authIntegration!.id,
    action: 'WEBHOOK_SECRET_ROTATED',
    resourceType: 'INTEGRATION',
    resourceId: req.authIntegration!.id,
  });

  res.json({ ok: true, webhookSecret: newSecret });
});

// GET /api/v1/integrations/ext/webhooks/deliveries
externalRoutes.get('/webhooks/deliveries', (req, res) => {
  const db = getDb();
  const deliveries = db
    .prepare(
      `SELECT id, event_id, event_type, target_url, status, attempts, last_http_status,
              last_error, next_retry_at, delivered_at, created_at
       FROM webhook_deliveries
       WHERE integration_id = ? AND business_id = ?
       ORDER BY created_at DESC, rowid DESC LIMIT 50`
    )
    .all(req.authIntegration!.id, req.authIntegration!.businessId);
  res.json({ deliveries });
});
