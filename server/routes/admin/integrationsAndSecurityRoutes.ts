import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../../db/database.js';
import { enforceBusinessAccess, requirePermission } from '../../middleware/auth.js';
import { writeAuditLog } from '../../services/auditService.js';
import { dispatchWebhookDelivery } from '../../services/webhookService.js';
import {
  encryptSecret,
  generateId,
  generateRandomToken,
  sha256Hex,
  validateWebhookUrl,
} from '../../utils/crypto.js';
import { getTenantWhereClause } from './adminShared.js';

export const integrationsAndSecurityRoutes = Router();

// Integrations & Webhooks Management
integrationsAndSecurityRoutes.get('/integrations', requirePermission('integration:manage'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'i.business_id');
  if (!scope.ok) return;

  const integrations = db
    .prepare(
      `SELECT i.id, i.business_id, b.name as business_name, i.name, i.client_id,
              i.api_key_prefix, i.webhook_url, i.allowed_events_json, i.is_active,
              i.webhook_secret_rotated_at, i.created_at
       FROM integrations i
       JOIN businesses b ON b.id = i.business_id
       WHERE ${scope.sql}
       ORDER BY i.created_at DESC`
    )
    .all(...scope.params);
  res.json({ integrations });
});

integrationsAndSecurityRoutes.post('/integrations', requirePermission('integration:manage'), (req, res) => {
  const schema = z.object({
    businessId: z.string().min(2),
    name: z.string().min(2).max(120),
    webhookUrl: z.string().url().nullable().optional(),
    allowedEvents: z.array(z.string()).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const access = enforceBusinessAccess(req, res, parsed.data.businessId);
  if (!access.allowed) return;

  if (parsed.data.webhookUrl) {
    const check = validateWebhookUrl(parsed.data.webhookUrl);
    if (!check.valid) {
      res.status(400).json({ error: 'INVALID_WEBHOOK_URL', message: check.reason });
      return;
    }
  }

  const db = getDb();
  const id = generateId('int');
  const clientId = `plc_${generateRandomToken(8)}`;
  const rawApiKey = `pl_live_${generateRandomToken(24)}`;
  const rawWebhookSecret = `whsec_${generateRandomToken(24)}`;

  db.prepare(
    `INSERT INTO integrations (
      id, business_id, name, client_id, api_key_hash, api_key_prefix,
      webhook_url, webhook_secret_enc, allowed_events_json, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  ).run(
    id,
    parsed.data.businessId,
    parsed.data.name.trim(),
    clientId,
    sha256Hex(rawApiKey),
    rawApiKey.slice(0, 14),
    parsed.data.webhookUrl ?? null,
    encryptSecret(rawWebhookSecret),
    JSON.stringify(
      parsed.data.allowedEvents || [
        'invoice.paid',
        'invoice.rejected',
        'invoice.expired',
        'payment.manual_pending',
      ]
    )
  );

  writeAuditLog(db, {
    businessId: parsed.data.businessId,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'INTEGRATION_CREATED',
    resourceType: 'INTEGRATION',
    resourceId: id,
    newState: { name: parsed.data.name, clientId, webhookUrl: parsed.data.webhookUrl ?? null },
  });

  res.status(201).json({
    integration: {
      id,
      businessId: parsed.data.businessId,
      name: parsed.data.name.trim(),
      clientId,
      webhookUrl: parsed.data.webhookUrl ?? null,
    },
    apiKey: rawApiKey,
    webhookSecret: rawWebhookSecret,
  });
});

integrationsAndSecurityRoutes.get('/webhooks/deliveries', requirePermission('integration:manage'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'd.business_id');
  if (!scope.ok) return;

  const deliveries = db
    .prepare(
      `SELECT d.*, i.name as integration_name
       FROM webhook_deliveries d
       JOIN integrations i ON i.id = d.integration_id
       WHERE ${scope.sql}
       ORDER BY d.created_at DESC LIMIT 100`
    )
    .all(...scope.params);
  res.json({ deliveries });
});

integrationsAndSecurityRoutes.post('/webhooks/deliveries/:id/retry', requirePermission('integration:manage'), async (req, res) => {
  const db = getDb();
  const delivery = db.prepare('SELECT id, business_id FROM webhook_deliveries WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string }
    | undefined;
  if (!delivery) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Webhook delivery not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, delivery.business_id);
  if (!access.allowed) return;

  const result = await dispatchWebhookDelivery(db, delivery.id);
  res.json(result);
});

// Security Alerts, Audit Logs, Reports
integrationsAndSecurityRoutes.get('/security/alerts', requirePermission('security:manage'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'business_id');
  if (!scope.ok) return;

  const alerts = db
    .prepare(
      `SELECT * FROM security_alerts
       WHERE (${scope.sql} ${req.authUser!.isSuperAdmin ? 'OR business_id IS NULL' : ''})
       ORDER BY created_at DESC LIMIT 100`
    )
    .all(...scope.params);
  res.json({ alerts });
});

integrationsAndSecurityRoutes.post('/security/alerts/:id/resolve', requirePermission('security:manage'), (req, res) => {
  const db = getDb();
  const alert = db.prepare('SELECT id, business_id FROM security_alerts WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string | null }
    | undefined;
  if (!alert) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Security alert not found' });
    return;
  }
  if (alert.business_id) {
    const access = enforceBusinessAccess(req, res, alert.business_id);
    if (!access.allowed) return;
  } else if (!req.authUser!.isSuperAdmin) {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Platform alerts require SUPER_ADMIN' });
    return;
  }

  db.prepare(
    `UPDATE security_alerts
     SET status = 'RESOLVED', resolved_by = ?, resolved_at = datetime('now')
     WHERE id = ?`
  ).run(req.authUser!.id, alert.id);

  res.json({ ok: true });
});

integrationsAndSecurityRoutes.get('/audit-logs', requirePermission('audit:read'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'business_id');
  if (!scope.ok) return;

  const logs = db
    .prepare(
      `SELECT * FROM audit_logs
       WHERE (${scope.sql} ${req.authUser!.isSuperAdmin ? 'OR business_id IS NULL' : ''})
       ORDER BY created_at DESC LIMIT 150`
    )
    .all(...scope.params);
  res.json({ auditLogs: logs });
});

integrationsAndSecurityRoutes.get('/reports/reconciliation', requirePermission('report:read'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 't.business_id');
  if (!scope.ok) return;

  const byProvider = db
    .prepare(
      `SELECT p.code as provider_code, p.name as provider_name,
              COUNT(t.id) as tx_count,
              COALESCE(SUM(t.amount_minor), 0) as total_amount_minor,
              SUM(CASE WHEN t.settled_invoice_id IS NOT NULL THEN 1 ELSE 0 END) as settled_count
       FROM transactions t
       JOIN payment_providers p ON p.id = t.provider_id
       WHERE ${scope.sql}
       GROUP BY p.id`
    )
    .all(...scope.params);

  res.json({ byProvider });
});
