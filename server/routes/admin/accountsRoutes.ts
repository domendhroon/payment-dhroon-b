import { Router } from 'express';
import { z } from 'zod';
import { getDb, withImmediateTransaction } from '../../db/database.js';
import { enforceBusinessAccess, requirePermission } from '../../middleware/auth.js';
import { writeAuditLog } from '../../services/auditService.js';
import { generateId } from '../../utils/crypto.js';
import { getTenantWhereClause } from './adminShared.js';

export const accountsRoutes = Router();

accountsRoutes.get('/accounts', requirePermission('account:manage'), (req, res) => {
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
       ORDER BY ra.created_at DESC, ra.rowid DESC`
    )
    .all(...scope.params);
  res.json({ accounts });
});

accountsRoutes.post('/accounts', requirePermission('account:manage'), (req, res) => {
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

accountsRoutes.patch('/accounts/:id', requirePermission('account:manage'), (req, res) => {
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

accountsRoutes.delete('/accounts/:id', requirePermission('account:manage'), (req, res) => {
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

accountsRoutes.get('/accounts/:id/reconciliation', requirePermission('account:manage'), (req, res) => {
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
