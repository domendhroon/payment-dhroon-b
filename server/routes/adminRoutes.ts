import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { getDb, withImmediateTransaction } from '../db/database.js';
import { InvoiceStatus } from '../db/types.js';
import {
  enforceBusinessAccess,
  requirePermission,
  requireUserAuth,
} from '../middleware/auth.js';
import { writeAuditLog } from '../services/auditService.js';
import { computeDeviceHealth, evaluateOfflineDevices } from '../services/deviceReliabilityService.js';
import { parseSmsWithProviders } from '../services/smsParserService.js';
import {
  confirmCodInvoice,
  createInvoice,
  manualReviewPaymentAttempt,
  submitPaymentAttempt,
  transitionInvoiceStatus,
} from '../services/verificationEngine.js';
import { dispatchWebhookDelivery, enqueueWebhookEvent } from '../services/webhookService.js';
import { buildCheckoutUrls } from './checkoutRoutes.js';
import {
  decryptSecret,
  encryptSecret,
  generateId,
  generateRandomToken,
  hashPassword,
  sha256Hex,
  validateWebhookUrl,
} from '../utils/crypto.js';

export const adminRoutes = Router();
adminRoutes.use(requireUserAuth);

function getTenantWhereClause(
  req: import('express').Request,
  res: import('express').Response,
  columnName = 'business_id'
): { ok: boolean; sql: string; params: string[] } {
  const requestedBiz = (req.query.businessId as string | undefined)?.trim();
  const access = enforceBusinessAccess(req, res, requestedBiz);
  if (!access.allowed) {
    return { ok: false, sql: '', params: [] };
  }
  if (access.scopedBusinessId) {
    return { ok: true, sql: `${columnName} = ?`, params: [access.scopedBusinessId] };
  }
  if (req.authUser!.isSuperAdmin) {
    return { ok: true, sql: '1 = 1', params: [] };
  }
  const placeholders = req.authUser!.businessIds.map(() => '?').join(',');
  return {
    ok: true,
    sql: `${columnName} IN (${placeholders})`,
    params: req.authUser!.businessIds,
  };
}

// 1. Dashboard Statistics
adminRoutes.get('/dashboard/stats', requirePermission('dashboard:read'), (req, res) => {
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
adminRoutes.get('/businesses', requirePermission('dashboard:read'), (req, res) => {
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

adminRoutes.post('/businesses', requirePermission('business:manage'), (req, res) => {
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

adminRoutes.patch('/businesses/:id', requirePermission('business:manage'), (req, res) => {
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
adminRoutes.get('/roles', requirePermission('user:manage'), (_req, res) => {
  const db = getDb();
  const roles = db.prepare('SELECT * FROM roles ORDER BY name ASC').all();
  res.json({ roles });
});

adminRoutes.get('/users', requirePermission('user:manage'), (req, res) => {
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

adminRoutes.post('/users', requirePermission('user:manage'), async (req, res) => {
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
adminRoutes.get('/providers', requirePermission('dashboard:read'), (_req, res) => {
  const db = getDb();
  const providers = db.prepare('SELECT * FROM payment_providers ORDER BY name ASC').all();
  res.json({ providers });
});

adminRoutes.post('/providers', requirePermission('provider:manage'), (req, res) => {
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

adminRoutes.post('/providers/test-parse', requirePermission('provider:manage'), (req, res) => {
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

// 5. Receiving Accounts
adminRoutes.get('/accounts', requirePermission('account:manage'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'ra.business_id');
  if (!scope.ok) return;

  const accounts = db
    .prepare(
      `SELECT ra.*, p.code as provider_code, p.name as provider_name,
              b.name as business_name, d.device_name, d.device_uid
       FROM receiving_accounts ra
       JOIN payment_providers p ON p.id = ra.provider_id
       JOIN businesses b ON b.id = ra.business_id
       LEFT JOIN android_devices d ON d.id = ra.device_id
       WHERE ${scope.sql}
       ORDER BY ra.created_at DESC`
    )
    .all(...scope.params);
  res.json({ accounts });
});

adminRoutes.post('/accounts', requirePermission('account:manage'), (req, res) => {
  const schema = z.object({
    businessId: z.string().min(2),
    providerCode: z.string().min(2),
    deviceId: z.string().nullable().optional(),
    accountNumber: z.string().min(4).max(40),
    accountHolderName: z.string().min(2).max(120),
    accountType: z.enum(['PERSONAL', 'AGENT', 'MERCHANT', 'BANK_ACCOUNT']),
    simSlot: z.number().int().min(0).max(4).nullable().optional(),
    dailyLimitMinor: z.number().int().positive().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const access = enforceBusinessAccess(req, res, parsed.data.businessId);
  if (!access.allowed) return;

  const db = getDb();
  const provider = db
    .prepare('SELECT id FROM payment_providers WHERE code = ? AND is_active = 1')
    .get(parsed.data.providerCode.toUpperCase()) as { id: string } | undefined;
  if (!provider) {
    res.status(404).json({ error: 'PROVIDER_NOT_FOUND', message: 'Payment provider not found' });
    return;
  }

  if (parsed.data.deviceId) {
    const dev = db
      .prepare('SELECT id FROM android_devices WHERE id = ? AND business_id = ?')
      .get(parsed.data.deviceId, parsed.data.businessId);
    if (!dev) {
      res.status(400).json({ error: 'INVALID_DEVICE', message: 'Device does not belong to this business' });
      return;
    }
  }

  const id = generateId('acc');
  try {
    db.prepare(
      `INSERT INTO receiving_accounts (
        id, business_id, provider_id, device_id, account_number, account_holder_name,
        account_type, sim_slot, verification_status, is_active, daily_limit_minor
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'VERIFIED', 1, ?)`
    ).run(
      id,
      parsed.data.businessId,
      provider.id,
      parsed.data.deviceId ?? null,
      parsed.data.accountNumber.trim(),
      parsed.data.accountHolderName.trim(),
      parsed.data.accountType,
      parsed.data.simSlot ?? null,
      parsed.data.dailyLimitMinor ?? null
    );

    writeAuditLog(db, {
      businessId: parsed.data.businessId,
      actorType: 'USER',
      actorId: req.authUser!.id,
      action: 'RECEIVING_ACCOUNT_CREATED',
      resourceType: 'RECEIVING_ACCOUNT',
      resourceId: id,
      newState: { providerCode: parsed.data.providerCode, accountType: parsed.data.accountType },
    });

    res.status(201).json({ account: db.prepare('SELECT * FROM receiving_accounts WHERE id = ?').get(id) });
  } catch {
    res.status(409).json({
      error: 'ACCOUNT_EXISTS',
      message: 'Receiving account number already registered for this provider',
    });
  }
});

adminRoutes.patch('/accounts/:id', requirePermission('account:manage'), (req, res) => {
  const schema = z.object({
    accountNumber: z.string().trim().min(4).max(40).optional(),
    accountHolderName: z.string().trim().min(2).max(120).optional(),
    accountType: z.enum(['PERSONAL', 'AGENT', 'MERCHANT', 'BANK_ACCOUNT']).optional(),
    isActive: z.boolean().optional(),
    verificationStatus: z.enum(['UNVERIFIED', 'VERIFIED', 'SUSPENDED']).optional(),
    deviceId: z.string().nullable().optional(),
    simSlot: z.number().int().min(0).max(4).nullable().optional(),
    dailyLimitMinor: z.number().int().positive().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM receiving_accounts WHERE id = ?').get(req.params.id) as
    | {
        id: string;
        business_id: string;
        provider_id: string;
        device_id: string | null;
        account_number: string;
        account_holder_name: string;
        account_type: string;
        sim_slot: number | null;
        verification_status: string;
        is_active: number;
        daily_limit_minor: number | null;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Receiving account not found' });
    return;
  }

  const access = enforceBusinessAccess(req, res, existing.business_id);
  if (!access.allowed) return;

  if (parsed.data.deviceId) {
    const dev = db
      .prepare('SELECT id FROM android_devices WHERE id = ? AND business_id = ?')
      .get(parsed.data.deviceId, existing.business_id);
    if (!dev) {
      res.status(400).json({ error: 'INVALID_DEVICE', message: 'Device does not belong to this business' });
      return;
    }
  }

  const nextAccountNumber = parsed.data.accountNumber ?? existing.account_number;
  const nextHolderName = parsed.data.accountHolderName ?? existing.account_holder_name;
  const nextAccountType = parsed.data.accountType ?? existing.account_type;
  const nextIsActive = parsed.data.isActive !== undefined ? (parsed.data.isActive ? 1 : 0) : existing.is_active;
  const nextVerificationStatus = parsed.data.verificationStatus ?? existing.verification_status;
  const nextDeviceId = parsed.data.deviceId !== undefined ? parsed.data.deviceId : existing.device_id;
  const nextSimSlot = parsed.data.simSlot !== undefined ? parsed.data.simSlot : existing.sim_slot;
  const nextDailyLimitMinor =
    parsed.data.dailyLimitMinor !== undefined ? parsed.data.dailyLimitMinor : existing.daily_limit_minor;

  try {
    db.prepare(
      `UPDATE receiving_accounts
       SET account_number = ?,
           account_holder_name = ?,
           account_type = ?,
           is_active = ?,
           verification_status = ?,
           device_id = ?,
           sim_slot = ?,
           daily_limit_minor = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextAccountNumber,
      nextHolderName,
      nextAccountType,
      nextIsActive,
      nextVerificationStatus,
      nextDeviceId,
      nextSimSlot,
      nextDailyLimitMinor,
      existing.id
    );

    const updated = db
      .prepare(
        `SELECT ra.*, p.code as provider_code, p.name as provider_name,
                b.name as business_name, d.device_name, d.device_uid
         FROM receiving_accounts ra
         JOIN payment_providers p ON p.id = ra.provider_id
         JOIN businesses b ON b.id = ra.business_id
         LEFT JOIN android_devices d ON d.id = ra.device_id
         WHERE ra.id = ?`
      )
      .get(existing.id);

    writeAuditLog(db, {
      businessId: existing.business_id,
      actorType: 'USER',
      actorId: req.authUser!.id,
      action: 'RECEIVING_ACCOUNT_UPDATED',
      resourceType: 'RECEIVING_ACCOUNT',
      resourceId: existing.id,
      previousState: {
        accountNumber: existing.account_number,
        accountHolderName: existing.account_holder_name,
        accountType: existing.account_type,
        isActive: Boolean(existing.is_active),
        verificationStatus: existing.verification_status,
      },
      newState: {
        accountNumber: nextAccountNumber,
        accountHolderName: nextHolderName,
        accountType: nextAccountType,
        isActive: Boolean(nextIsActive),
        verificationStatus: nextVerificationStatus,
      },
    });

    res.json({ account: updated });
  } catch {
    res.status(409).json({
      error: 'ACCOUNT_EXISTS',
      message: 'Receiving account number already registered for this provider',
    });
  }
});

adminRoutes.delete('/accounts/:id', requirePermission('account:manage'), (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM receiving_accounts WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; account_number: string; account_holder_name: string; account_type: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Receiving account not found' });
    return;
  }

  const access = enforceBusinessAccess(req, res, existing.business_id);
  if (!access.allowed) return;

  const invCount = (
    db.prepare('SELECT COUNT(*) as c FROM invoices WHERE receiving_account_id = ?').get(existing.id) as { c: number }
  ).c;
  const txCount = (
    db.prepare('SELECT COUNT(*) as c FROM transactions WHERE receiving_account_id = ?').get(existing.id) as { c: number }
  ).c;
  const attemptCount = (
    db.prepare('SELECT COUNT(*) as c FROM payment_attempts WHERE receiving_account_id = ?').get(existing.id) as {
      c: number;
    }
  ).c;

  if (invCount > 0 || txCount > 0 || attemptCount > 0) {
    res.status(409).json({
      error: 'ACCOUNT_IN_USE',
      message: 'This receiving number already has payment history. Disable it instead of deleting.',
    });
    return;
  }

  withImmediateTransaction(db, () => {
    db.prepare('DELETE FROM receiving_accounts WHERE id = ?').run(existing.id);
    writeAuditLog(db, {
      businessId: existing.business_id,
      actorType: 'USER',
      actorId: req.authUser!.id,
      action: 'RECEIVING_ACCOUNT_DELETED',
      resourceType: 'RECEIVING_ACCOUNT',
      resourceId: existing.id,
      previousState: {
        accountNumber: existing.account_number,
        accountHolderName: existing.account_holder_name,
        accountType: existing.account_type,
      },
    });
  });

  res.json({ ok: true, deletedId: existing.id });
});

adminRoutes.get('/accounts/:id/reconciliation', requirePermission('account:manage'), (req, res) => {
  const db = getDb();
  const account = db.prepare('SELECT * FROM receiving_accounts WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string }
    | undefined;
  if (!account) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Receiving account not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, account.business_id);
  if (!access.allowed) return;

  const summary = db
    .prepare(
      `SELECT
         COUNT(*) as total_transactions,
         COALESCE(SUM(amount_minor), 0) as total_received_minor,
         COALESCE(SUM(CASE WHEN settled_invoice_id IS NOT NULL THEN amount_minor ELSE 0 END), 0) as settled_minor,
         COALESCE(SUM(CASE WHEN settled_invoice_id IS NULL AND tx_status != 'REJECTED' THEN amount_minor ELSE 0 END), 0) as unsettled_minor
       FROM transactions WHERE receiving_account_id = ?`
    )
    .get(account.id);

  res.json({ account, summary });
});

// 6. Android Device Management
adminRoutes.get('/devices', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 'd.business_id');
  if (!scope.ok) return;

  const devices = db
    .prepare(
      `SELECT d.id, d.business_id, b.name as business_name, d.device_uid, d.device_name,
              d.status, d.app_version, d.sim_info_json, d.health_json,
              d.last_heartbeat_at, d.last_sync_at, d.last_successful_sync_at,
              d.pending_event_count, d.offline_threshold_sec, d.last_reboot_at, d.last_sync_error,
              d.approved_at, d.revoked_at, d.created_at,
              (SELECT COUNT(*) FROM sms_events se WHERE se.device_id = d.id) as synced_sms_count
       FROM android_devices d
       JOIN businesses b ON b.id = d.business_id
       WHERE ${scope.sql}
       ORDER BY d.created_at DESC`
    )
    .all(...scope.params) as Array<
    Parameters<typeof computeDeviceHealth>[0] & Record<string, unknown>
  >;

  const enriched = devices.map((d) => ({
    ...d,
    reliability: computeDeviceHealth(d),
  }));
  res.json({ devices: enriched });
});

adminRoutes.patch('/devices/:id', requirePermission('device:manage'), (req, res) => {
  const schema = z.object({
    deviceName: z.string().min(2).max(120).optional(),
    offlineThresholdSec: z.number().int().min(30).max(86400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const device = db.prepare('SELECT id, business_id FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  db.prepare(
    `UPDATE android_devices
     SET device_name = COALESCE(?, device_name),
         offline_threshold_sec = COALESCE(?, offline_threshold_sec),
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(parsed.data.deviceName ?? null, parsed.data.offlineThresholdSec ?? null, device.id);

  res.json({ device: db.prepare('SELECT * FROM android_devices WHERE id = ?').get(device.id) });
});

adminRoutes.post('/devices/check-offline', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const allowedBusinesses = req.authUser!.isSuperAdmin ? undefined : req.authUser!.businessIds;
  const triggered = evaluateOfflineDevices(db, Date.now(), allowedBusinesses);
  res.json({ evaluatedAt: new Date().toISOString(), offlineAlertsTriggered: triggered });
});

adminRoutes.get('/devices/pairing-tokens', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const scope = getTenantWhereClause(req, res, 't.business_id');
  if (!scope.ok) return;

  const pairingTokens = db
    .prepare(
      `SELECT t.id, t.business_id, b.name as business_name, t.label,
              t.created_at, t.used_at, t.used_by_device_id, d.device_name as used_by_device_name
       FROM device_pairing_tokens t
       JOIN businesses b ON b.id = t.business_id
       LEFT JOIN android_devices d ON d.id = t.used_by_device_id
       WHERE ${scope.sql}
       ORDER BY t.created_at DESC`
    )
    .all(...scope.params);

  res.json({ pairingTokens });
});

adminRoutes.post('/devices/pairing-token', requirePermission('device:manage'), (req, res) => {
  const schema = z.object({
    businessId: z.string().min(2),
    label: z.string().min(2).max(80),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const access = enforceBusinessAccess(req, res, parsed.data.businessId);
  if (!access.allowed) return;

  const db = getDb();
  const rawToken = `plpair_${generateRandomToken(16)}`;
  const id = generateId('ptok');
  // Valid until explicitly deleted by an administrator
  const expiresAt = '9999-12-31T23:59:59.000Z';

  db.prepare(
    `INSERT INTO device_pairing_tokens (id, business_id, token_hash, label, created_by, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, parsed.data.businessId, sha256Hex(rawToken), parsed.data.label.trim(), req.authUser!.id, expiresAt);

  writeAuditLog(db, {
    businessId: parsed.data.businessId,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'DEVICE_PAIRING_TOKEN_ISSUED',
    resourceType: 'PAIRING_TOKEN',
    resourceId: id,
    newState: { label: parsed.data.label, neverExpires: true },
  });

  res.status(201).json({
    pairingTokenId: id,
    pairingToken: rawToken,
    expiresAt: null,
    neverExpires: true,
    businessId: parsed.data.businessId,
  });
});

adminRoutes.delete('/devices/pairing-tokens/:id', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const tokenRow = db
    .prepare('SELECT id, business_id, label FROM device_pairing_tokens WHERE id = ?')
    .get(req.params.id) as { id: string; business_id: string; label: string } | undefined;

  if (!tokenRow) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Pairing code not found' });
    return;
  }

  const access = enforceBusinessAccess(req, res, tokenRow.business_id);
  if (!access.allowed) return;

  db.prepare('DELETE FROM device_pairing_tokens WHERE id = ?').run(tokenRow.id);

  writeAuditLog(db, {
    businessId: tokenRow.business_id,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'DEVICE_PAIRING_TOKEN_DELETED',
    resourceType: 'PAIRING_TOKEN',
    resourceId: tokenRow.id,
    previousState: { label: tokenRow.label },
  });

  res.json({ ok: true, deletedId: tokenRow.id });
});

adminRoutes.post('/devices/:id/approve', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const device = db.prepare('SELECT * FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; status: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  if (device.status === 'REVOKED') {
    res.status(400).json({ error: 'DEVICE_REVOKED', message: 'Revoked device cannot be re-approved; re-enroll required' });
    return;
  }

  db.prepare(
    `UPDATE android_devices
     SET status = 'ACTIVE', approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`
  ).run(req.authUser!.id, device.id);

  writeAuditLog(db, {
    businessId: device.business_id,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'DEVICE_APPROVED',
    resourceType: 'ANDROID_DEVICE',
    resourceId: device.id,
    previousState: { status: device.status },
    newState: { status: 'ACTIVE' },
  });

  res.json({ ok: true, status: 'ACTIVE' });
});

adminRoutes.post('/devices/:id/revoke', requirePermission('device:manage'), (req, res) => {
  const schema = z.object({ reason: z.string().min(3).max(240).default('Revoked by administrator') });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const device = db.prepare('SELECT * FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; status: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  db.prepare(
    `UPDATE android_devices
     SET status = 'REVOKED', revoked_by = ?, revoked_at = datetime('now'),
         revocation_reason = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(req.authUser!.id, parsed.data.reason, device.id);

  writeAuditLog(db, {
    businessId: device.business_id,
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'DEVICE_REVOKED',
    resourceType: 'ANDROID_DEVICE',
    resourceId: device.id,
    previousState: { status: device.status },
    newState: { status: 'REVOKED', reason: parsed.data.reason },
  });

  res.json({ ok: true, status: 'REVOKED' });
});

adminRoutes.delete('/devices/:id', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const device = db.prepare('SELECT * FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string; device_uid: string; device_name: string; status: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  withImmediateTransaction(db, () => {
    db.prepare('UPDATE device_pairing_tokens SET used_by_device_id = NULL WHERE used_by_device_id = ?').run(
      device.id
    );
    db.prepare('DELETE FROM sms_events WHERE device_id = ?').run(device.id);
    db.prepare('DELETE FROM android_devices WHERE id = ?').run(device.id);

    writeAuditLog(db, {
      businessId: device.business_id,
      actorType: 'USER',
      actorId: req.authUser!.id,
      action: 'DEVICE_DELETED',
      resourceType: 'ANDROID_DEVICE',
      resourceId: device.id,
      previousState: {
        deviceUid: device.device_uid,
        deviceName: device.device_name,
        status: device.status,
      },
    });
  });

  res.json({ ok: true, deletedId: device.id });
});

adminRoutes.get('/devices/:id/events', requirePermission('device:manage'), (req, res) => {
  const db = getDb();
  const device = db.prepare('SELECT id, business_id FROM android_devices WHERE id = ?').get(req.params.id) as
    | { id: string; business_id: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Device not found' });
    return;
  }
  const access = enforceBusinessAccess(req, res, device.business_id);
  if (!access.allowed) return;

  const events = db
    .prepare(
      `SELECT id, provider_id, receiving_account_id, sender_address, parsed_json,
              received_at, ingested_at, status
       FROM sms_events WHERE device_id = ? ORDER BY created_at DESC LIMIT 50`
    )
    .all(device.id);
  res.json({ events });
});

// 7. Invoices (Admin View & Management)
adminRoutes.get('/invoices', requirePermission('invoice:read'), (req, res) => {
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
         ORDER BY i.created_at DESC LIMIT 100`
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

adminRoutes.post('/invoices', requirePermission('invoice:write'), (req, res) => {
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

adminRoutes.get('/invoices/:id', requirePermission('invoice:read'), (req, res) => {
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
    .prepare('SELECT * FROM invoice_status_history WHERE invoice_id = ? ORDER BY created_at ASC')
    .all(invoice.id);
  const attempts = db
    .prepare('SELECT * FROM payment_attempts WHERE invoice_id = ? ORDER BY created_at DESC')
    .all(invoice.id);

  res.json({ invoice, history, attempts });
});

adminRoutes.post('/invoices/:id/attempts', requirePermission('invoice:write'), (req, res) => {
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

adminRoutes.post('/invoices/:id/cancel', requirePermission('invoice:write'), (req, res) => {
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

adminRoutes.post('/invoices/:id/cod-confirm', requirePermission('verification:manual_approve'), (req, res) => {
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

adminRoutes.post('/invoices/expire-overdue', requirePermission('invoice:write'), (req, res) => {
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

// 8. Transactions & Adjustments
adminRoutes.get('/transactions', requirePermission('transaction:read'), (req, res) => {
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
       ORDER BY t.created_at DESC LIMIT 100`
    )
    .all(...params);

  res.json({ transactions });
});

adminRoutes.get('/sms-events', requirePermission('transaction:read'), (req, res) => {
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
       ORDER BY se.created_at DESC LIMIT 100`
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

adminRoutes.post('/transactions/:id/adjust', requirePermission('transaction:adjust'), (req, res) => {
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

// 9. Manual Verifications
adminRoutes.get('/verifications/pending', requirePermission('transaction:read'), (req, res) => {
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
       ORDER BY pa.created_at ASC`
    )
    .all(...scope.params) as Array<Record<string, unknown>>;

  // Attach candidate unconsumed SMS transactions in same business + provider for investigator view
  const candidateStmt = db.prepare(
    `SELECT id, sender_number, external_tx_id, amount_minor, tx_type, tx_status, fraud_score, tx_timestamp
     FROM transactions
     WHERE business_id = ? AND provider_id = ? AND settled_invoice_id IS NULL
     ORDER BY created_at DESC LIMIT 10`
  );

  const enriched = attempts.map((a) => ({
    ...a,
    candidateTransactions: candidateStmt.all(a.business_id, a.provider_id),
  }));

  res.json({ pendingVerifications: enriched });
});

adminRoutes.post('/verifications/:attemptId/confirm', requirePermission('verification:manual_approve'), (req, res) => {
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

adminRoutes.post('/verifications/:attemptId/reject', requirePermission('verification:manual_approve'), (req, res) => {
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

// 10. Integrations & Webhooks Management
adminRoutes.get('/integrations', requirePermission('integration:manage'), (req, res) => {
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

adminRoutes.post('/integrations', requirePermission('integration:manage'), (req, res) => {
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

adminRoutes.get('/webhooks/deliveries', requirePermission('integration:manage'), (req, res) => {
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

adminRoutes.post('/webhooks/deliveries/:id/retry', requirePermission('integration:manage'), async (req, res) => {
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

// 11. Security Alerts, Audit Logs, Reports
adminRoutes.get('/security/alerts', requirePermission('security:manage'), (req, res) => {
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

adminRoutes.post('/security/alerts/:id/resolve', requirePermission('security:manage'), (req, res) => {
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

adminRoutes.get('/audit-logs', requirePermission('audit:read'), (req, res) => {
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

adminRoutes.get('/reports/reconciliation', requirePermission('report:read'), (req, res) => {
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
