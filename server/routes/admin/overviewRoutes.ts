import { Router } from 'express';
import { z } from 'zod';
import { getDb, withImmediateTransaction } from '../../db/database.js';
import { enforceBusinessAccess, requirePermission } from '../../middleware/auth.js';
import { writeAuditLog } from '../../services/auditService.js';
import { parseSmsWithProviders } from '../../services/smsParserService.js';
import { generateId, hashPassword } from '../../utils/crypto.js';
import { getTenantWhereClause } from './adminShared.js';

export const overviewRoutes = Router();

// 1. Dashboard Statistics
overviewRoutes.get('/dashboard/stats', requirePermission('dashboard:read'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'business_id');
  if (!scope.ok) return;

  const invStats = db
    .prepare(
      `SELECT
         COUNT(*) as total_invoices,
         SUM(CASE WHEN status = 'PAID' THEN 1 ELSE 0 END) as paid_invoices,
         SUM(CASE WHEN status IN ('MANUAL_VERIFICATION_PENDING', 'OVERPAID') THEN 1 ELSE 0 END) as manual_pending_invoices,
         SUM(CASE WHEN status IN ('UNPAID', 'AUTO_VERIFICATION_PENDING', 'VERIFICATION_PENDING') THEN 1 ELSE 0 END) as awaiting_invoices,
         COALESCE(SUM(CASE WHEN status = 'PAID' THEN expected_amount_minor ELSE 0 END), 0) as paid_volume_minor
       FROM invoices WHERE ${scope.sql}`
    )
    .get(...scope.params);

  const txStats = db
    .prepare(
      `SELECT
         COUNT(*) as total_transactions,
         SUM(CASE WHEN verification_status = 'AUTO_VERIFIED' THEN 1 ELSE 0 END) as auto_verified_count,
         SUM(CASE WHEN verification_status = 'MANUAL_VERIFIED' THEN 1 ELSE 0 END) as manual_verified_count,
         SUM(CASE WHEN verification_status = 'FLAGGED' THEN 1 ELSE 0 END) as flagged_count
       FROM transactions WHERE ${scope.sql}`
    )
    .get(...scope.params);

  const deviceStats = db
    .prepare(
      `SELECT
         COUNT(*) as total_devices,
         SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) as active_devices,
         SUM(CASE WHEN status = 'PENDING_APPROVAL' THEN 1 ELSE 0 END) as pending_devices,
         SUM(CASE WHEN status = 'REVOKED' THEN 1 ELSE 0 END) as revoked_devices
       FROM android_devices WHERE ${scope.sql}`
    )
    .get(...scope.params);

  const openAlerts = db
    .prepare(
      `SELECT COUNT(*) as open_alerts FROM security_alerts WHERE status = 'OPEN' AND (${scope.sql} OR business_id IS NULL)`
    )
    .get(...scope.params);

  res.json({ invoices: invStats, transactions: txStats, devices: deviceStats, alerts: openAlerts });
});

// 2. Businesses (Multi-Tenant Management)
overviewRoutes.get('/businesses', requirePermission('dashboard:read'), (req, res) => {
  const db = getDb();
  if (req.authUser!.isSuperAdmin) {
    const businesses = db.prepare('SELECT * FROM businesses ORDER BY created_at DESC').all();
    res.json({ businesses });
    return;
  }
  if (req.authUser!.businessIds.length === 0) {
    res.json({ businesses: [] });
    return;
  }
  const placeholders = req.authUser!.businessIds.map(() => '?').join(',');
  const businesses = db
    .prepare(`SELECT * FROM businesses WHERE id IN (${placeholders}) ORDER BY created_at DESC`)
    .all(...req.authUser!.businessIds);
  res.json({ businesses });
});

overviewRoutes.post('/businesses', requirePermission('business:manage'), (req, res) => {
  const schema = z.object({
    code: z.string().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/),
    name: z.string().min(2).max(120),
    defaultCurrency: z.string().length(3).default('BDT'),
    paymentSettings: z.record(z.string(), z.unknown()).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const id = generateId('biz');
  try {
    db.prepare(
      `INSERT INTO businesses (id, code, name, status, default_currency, payment_settings_json)
       VALUES (?, ?, ?, 'ACTIVE', ?, ?)`
    ).run(
      id,
      parsed.data.code.toUpperCase(),
      parsed.data.name.trim(),
      parsed.data.defaultCurrency.toUpperCase(),
      JSON.stringify(parsed.data.paymentSettings || {})
    );

    writeAuditLog(db, {
      businessId: id,
      actorType: 'USER',
      actorId: req.authUser!.id,
      action: 'BUSINESS_CREATED',
      resourceType: 'BUSINESS',
      resourceId: id,
      newState: { code: parsed.data.code.toUpperCase(), name: parsed.data.name },
      ipAddress: req.ip,
    });

    res.status(201).json({ business: db.prepare('SELECT * FROM businesses WHERE id = ?').get(id) });
  } catch {
    res.status(409).json({ error: 'BUSINESS_CODE_EXISTS', message: 'Business code already exists' });
  }
});

overviewRoutes.patch('/businesses/:id', requirePermission('business:manage'), (req, res) => {
  const schema = z.object({
    name: z.string().min(2).max(120).optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED', 'ARCHIVED']).optional(),
    paymentSettings: z.record(z.string(), z.unknown()).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }
  if (!req.authUser!.isSuperAdmin) {
    const access = enforceBusinessAccess(req, res, req.params.id);
    if (!access.allowed) return;
  }
  const db = getDb();
  const existing = db.prepare('SELECT * FROM businesses WHERE id = ?').get(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Business not found' });
    return;
  }
  db.prepare(
    `UPDATE businesses
     SET name = COALESCE(?, name),
         status = COALESCE(?, status),
         payment_settings_json = COALESCE(?, payment_settings_json),
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    parsed.data.name ?? null,
    parsed.data.status ?? null,
    parsed.data.paymentSettings ? JSON.stringify(parsed.data.paymentSettings) : null,
    req.params.id
  );
  res.json({ business: db.prepare('SELECT * FROM businesses WHERE id = ?').get(req.params.id) });
});

// 3. Users & RBAC
overviewRoutes.get('/roles', requirePermission('user:manage'), (_req, res) => {
  const db = getDb();
  const roles = db.prepare('SELECT * FROM roles ORDER BY name ASC').all();
  res.json({ roles });
});

overviewRoutes.get('/users', requirePermission('user:manage'), (req, res) => {
  const db = getDb();
  const users = db
    .prepare('SELECT id, email, full_name, mfa_enabled, status, created_at FROM users ORDER BY created_at DESC')
    .all() as Array<{ id: string; email: string; full_name: string; mfa_enabled: number; status: string; created_at: string }>;

  const rolesStmt = db.prepare(
    `SELECT ur.id, ur.business_id, r.name as role_name
     FROM user_roles ur JOIN roles r ON r.id = ur.role_id
     WHERE ur.user_id = ?`
  );

  const enriched = users
    .map((u) => {
      const roles = rolesStmt.all(u.id) as Array<{ id: string; business_id: string | null; role_name: string }>;
      return { ...u, roles };
    })
    .filter((u) => {
      if (req.authUser!.isSuperAdmin) return true;
      return u.roles.some((r) => r.business_id && req.authUser!.businessIds.includes(r.business_id));
    });

  res.json({ users: enriched });
});

overviewRoutes.post('/users', requirePermission('user:manage'), async (req, res) => {
  const schema = z.object({
    email: z.string().email().max(160),
    fullName: z.string().min(2).max(120),
    password: z.string().min(10).max(128),
    roleName: z.enum(['SUPER_ADMIN', 'BUSINESS_ADMIN', 'FINANCE_REVIEWER', 'OPERATOR', 'AUDITOR']),
    businessId: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  if (parsed.data.roleName === 'SUPER_ADMIN' && !req.authUser!.isSuperAdmin) {
    res.status(403).json({ error: 'FORBIDDEN', message: 'Only SUPER_ADMIN can create SUPER_ADMIN users' });
    return;
  }
  if (parsed.data.roleName !== 'SUPER_ADMIN') {
    const access = enforceBusinessAccess(req, res, parsed.data.businessId);
    if (!access.allowed) return;
    if (!parsed.data.businessId) {
      res.status(400).json({ error: 'BUSINESS_ID_REQUIRED', message: 'Non-super-admin roles require a businessId' });
      return;
    }
  }

  const db = getDb();
  const role = db.prepare('SELECT id FROM roles WHERE name = ?').get(parsed.data.roleName) as
    | { id: string }
    | undefined;
  if (!role) {
    res.status(400).json({ error: 'INVALID_ROLE', message: 'Role not found' });
    return;
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const userId = generateId('usr');
  const email = parsed.data.email.trim().toLowerCase();

  try {
    withImmediateTransaction(db, () => {
      db.prepare(
        `INSERT INTO users (id, email, full_name, password_hash, status) VALUES (?, ?, ?, ?, 'ACTIVE')`
      ).run(userId, email, parsed.data.fullName.trim(), passwordHash);

      db.prepare(
        `INSERT INTO user_roles (id, user_id, role_id, business_id) VALUES (?, ?, ?, ?)`
      ).run(generateId('ur'), userId, role.id, parsed.data.roleName === 'SUPER_ADMIN' ? null : parsed.data.businessId);

      writeAuditLog(db, {
        businessId: parsed.data.businessId ?? null,
        actorType: 'USER',
        actorId: req.authUser!.id,
        action: 'USER_CREATED',
        resourceType: 'USER',
        resourceId: userId,
        newState: { email, roleName: parsed.data.roleName, businessId: parsed.data.businessId ?? null },
      });
    });

    res.status(201).json({
      user: db.prepare('SELECT id, email, full_name, status, created_at FROM users WHERE id = ?').get(userId),
    });
  } catch {
    res.status(409).json({ error: 'EMAIL_EXISTS', message: 'Email address already registered' });
  }
});

// 4. Payment Providers
overviewRoutes.get('/providers', requirePermission('dashboard:read'), (_req, res) => {
  const db = getDb();
  const providers = db.prepare('SELECT * FROM payment_providers ORDER BY name ASC').all();
  res.json({ providers });
});

overviewRoutes.post('/providers', requirePermission('provider:manage'), (req, res) => {
  const schema = z.object({
    code: z.string().min(2).max(40).regex(/^[A-Za-z0-9_]+$/),
    name: z.string().min(2).max(80),
    providerType: z.enum(['MFS', 'BANK', 'QR', 'CASH', 'OTHER']),
    smsSenders: z.array(z.string().min(1)).default([]),
    parsingRules: z
      .array(
        z.object({
          name: z.string().min(1),
          txType: z.string().min(1),
          pattern: z.string().min(3),
          groups: z.object({ amount: z.number().int(), sender: z.number().int(), txId: z.number().int() }),
        })
      )
      .default([]),
    txidRegex: z.string().default('^[A-Z0-9]{6,24}$'),
    supportedTxTypes: z.array(z.string()).default(['SEND_MONEY_RECEIVED']),
    currency: z.string().length(3).default('BDT'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const id = generateId('prov');
  try {
    db.prepare(
      `INSERT INTO payment_providers (
        id, code, name, provider_type, sms_senders_json, parsing_rules_json,
        txid_regex, supported_tx_types_json, currency, verification_capabilities_json, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{"sms_evidence":true,"official_api":false}', 1)`
    ).run(
      id,
      parsed.data.code.toUpperCase(),
      parsed.data.name,
      parsed.data.providerType,
      JSON.stringify(parsed.data.smsSenders),
      JSON.stringify(parsed.data.parsingRules),
      parsed.data.txidRegex,
      JSON.stringify(parsed.data.supportedTxTypes),
      parsed.data.currency.toUpperCase()
    );
    res.status(201).json({ provider: db.prepare('SELECT * FROM payment_providers WHERE id = ?').get(id) });
  } catch {
    res.status(409).json({ error: 'PROVIDER_EXISTS', message: 'Provider code already exists' });
  }
});

overviewRoutes.post('/providers/test-parse', requirePermission('provider:manage'), (req, res) => {
  const schema = z.object({
    senderAddress: z.string().min(1),
    body: z.string().min(1),
    hintedProviderCode: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }
  const db = getDb();
  const result = parseSmsWithProviders(
    db,
    parsed.data.senderAddress,
    parsed.data.body,
    parsed.data.hintedProviderCode
  );
  res.json({ parsed: result });
});
