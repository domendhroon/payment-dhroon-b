import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { getDb, withImmediateTransaction } from '../db/database.js';
import { loadAuthUser, requireUserAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { createSecurityAlert, writeAuditLog } from '../services/auditService.js';
import {
  decryptSecret,
  encryptSecret,
  generateId,
  generateRandomToken,
  generateTotpSecret,
  hashPassword,
  sha256Hex,
  signSessionToken,
  timingSafeEqualStr,
  verifyPassword,
  verifyTotpCode,
} from '../utils/crypto.js';

export const authRoutes = Router();

const authLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'auth',
});

const bootstrapSchema = z.object({
  email: z.string().email().max(160),
  fullName: z.string().min(2).max(120),
  password: z.string().min(10).max(128),
  passcode: z.string().optional(),
  defaultBusinessName: z.string().min(2).max(120).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  mfaCode: z.string().optional(),
});

authRoutes.get('/bootstrap-status', (_req, res) => {
  const db = getDb();
  const userCount = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
  res.json({
    needsBootstrap: userCount === 0,
    requiresPasscode: Boolean(env.adminBootstrapPasscode),
  });
});

authRoutes.post('/bootstrap', authLimiter, async (req, res) => {
  const parsed = bootstrapSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();

  if (env.adminBootstrapPasscode) {
    const provided = parsed.data.passcode?.trim() || '';
    if (!provided || !timingSafeEqualStr(provided, env.adminBootstrapPasscode)) {
      res.status(403).json({
        error: 'INVALID_BOOTSTRAP_PASSCODE',
        message: 'Invalid bootstrap passcode',
      });
      return;
    }
  }

  try {
    const passwordHash = await hashPassword(parsed.data.password);
    const email = parsed.data.email.trim().toLowerCase();

    const result = withImmediateTransaction(db, () => {
      const existingUsers = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
      if (existingUsers > 0) {
        throw new Error('BOOTSTRAP_LOCKED');
      }

      const userId = generateId('usr');
      db.prepare(
        `INSERT INTO users (id, email, full_name, password_hash, status) VALUES (?, ?, ?, ?, 'ACTIVE')`
      ).run(userId, email, parsed.data.fullName.trim(), passwordHash);

      db.prepare(
        `INSERT INTO user_roles (id, user_id, role_id, business_id) VALUES (?, ?, 'role_super_admin', NULL)`
      ).run(generateId('ur'), userId);

      let businessId: string | null = null;
      if (parsed.data.defaultBusinessName) {
        businessId = generateId('biz');
        const code = parsed.data.defaultBusinessName
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '_')
          .slice(0, 24);
        db.prepare(
          `INSERT INTO businesses (id, code, name, status, default_currency) VALUES (?, ?, ?, 'ACTIVE', 'BDT')`
        ).run(businessId, `${code}_${businessId.slice(-4).toUpperCase()}`, parsed.data.defaultBusinessName.trim());
      }

      const sessionId = generateId('ses');
      const expiresAt = new Date(Date.now() + env.sessionTtlMs).toISOString();
      const token = signSessionToken({ sid: sessionId, uid: userId, exp: Date.now() + env.sessionTtlMs });

      db.prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, expires_at, ip_address, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        sessionId,
        userId,
        sha256Hex(token),
        expiresAt,
        req.ip || null,
        req.headers['user-agent'] || null
      );

      writeAuditLog(db, {
        businessId,
        actorType: 'USER',
        actorId: userId,
        action: 'PLATFORM_ADMIN_BOOTSTRAPPED',
        resourceType: 'USER',
        resourceId: userId,
        newState: { email, role: 'SUPER_ADMIN', businessId },
        ipAddress: req.ip,
      });

      return { userId, token, expiresAt, businessId };
    });

    const authUser = loadAuthUser(db, result.userId);
    res.status(201).json({
      token: result.token,
      expiresAt: result.expiresAt,
      user: authUser,
      businessId: result.businessId,
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'BOOTSTRAP_LOCKED') {
      res.status(409).json({
        error: 'BOOTSTRAP_ALREADY_COMPLETED',
        message: 'Platform administrator already exists; bootstrap is locked.',
      });
      return;
    }
    res.status(500).json({ error: 'BOOTSTRAP_FAILED', message: 'Unable to bootstrap admin user' });
  }
});

authRoutes.post('/login', authLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const email = parsed.data.email.trim().toLowerCase();
  const user = db
    .prepare('SELECT id, email, full_name, password_hash, mfa_enabled, mfa_secret_enc, status FROM users WHERE email = ?')
    .get(email) as
    | {
        id: string;
        email: string;
        full_name: string;
        password_hash: string;
        mfa_enabled: number;
        mfa_secret_enc: string | null;
        status: string;
      }
    | undefined;

  if (!user || user.status !== 'ACTIVE') {
    res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
    return;
  }

  const passwordOk = await verifyPassword(parsed.data.password, user.password_hash);
  if (!passwordOk) {
    createSecurityAlert(db, {
      alertType: 'FAILED_LOGIN_ATTEMPT',
      severity: 'LOW',
      title: `Failed login attempt for ${email}`,
      details: { ip: req.ip },
    });
    res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
    return;
  }

  if (user.mfa_enabled) {
    const code = parsed.data.mfaCode?.trim() || '';
    if (!code) {
      res.status(401).json({
        error: 'MFA_REQUIRED',
        message: 'Multi-factor authentication code is required',
      });
      return;
    }
    if (!user.mfa_secret_enc) {
      res.status(500).json({ error: 'MFA_MISCONFIGURED', message: 'MFA secret missing' });
      return;
    }
    const secret = decryptSecret(user.mfa_secret_enc);
    if (!verifyTotpCode(secret, code)) {
      res.status(401).json({ error: 'INVALID_MFA_CODE', message: 'Invalid MFA verification code' });
      return;
    }
  }

  const sessionId = generateId('ses');
  const expMs = Date.now() + env.sessionTtlMs;
  const expiresAt = new Date(expMs).toISOString();
  const token = signSessionToken({ sid: sessionId, uid: user.id, exp: expMs });

  db.prepare(
    `INSERT INTO user_sessions (id, user_id, token_hash, expires_at, ip_address, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    sessionId,
    user.id,
    sha256Hex(token),
    expiresAt,
    req.ip || null,
    req.headers['user-agent'] || null
  );

  writeAuditLog(db, {
    actorType: 'USER',
    actorId: user.id,
    action: 'USER_LOGIN',
    resourceType: 'SESSION',
    resourceId: sessionId,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'] || null,
  });

  const authUser = loadAuthUser(db, user.id);
  res.json({ token, expiresAt, user: authUser });
});

authRoutes.post('/logout', requireUserAuth, (req, res) => {
  const db = getDb();
  if (req.sessionId) {
    db.prepare(`UPDATE user_sessions SET revoked_at = datetime('now') WHERE id = ?`).run(req.sessionId);
  }
  res.json({ ok: true });
});

authRoutes.get('/me', requireUserAuth, (req, res) => {
  res.json({ user: req.authUser });
});

authRoutes.post('/mfa/setup', requireUserAuth, (req, res) => {
  const db = getDb();
  const user = req.authUser!;
  const secret = generateTotpSecret();
  const encrypted = encryptSecret(secret);
  db.prepare(`UPDATE users SET mfa_secret_enc = ?, updated_at = datetime('now') WHERE id = ?`).run(
    encrypted,
    user.id
  );
  const otpauthUri = `otpauth://totp/DhroonPayLedger:${encodeURIComponent(user.email)}?secret=${secret}&issuer=DhroonPayLedger`;
  res.json({ secret, otpauthUri });
});

authRoutes.post('/mfa/enable', requireUserAuth, (req, res) => {
  const schema = z.object({ code: z.string().regex(/^\d{6}$/) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide a valid 6-digit code' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT mfa_secret_enc FROM users WHERE id = ?')
    .get(req.authUser!.id) as { mfa_secret_enc: string | null } | undefined;

  if (!row?.mfa_secret_enc) {
    res.status(400).json({ error: 'MFA_NOT_INITIALIZED', message: 'Call /mfa/setup first' });
    return;
  }

  const secret = decryptSecret(row.mfa_secret_enc);
  if (!verifyTotpCode(secret, parsed.data.code)) {
    res.status(400).json({ error: 'INVALID_MFA_CODE', message: 'Verification code did not match' });
    return;
  }

  db.prepare(`UPDATE users SET mfa_enabled = 1, updated_at = datetime('now') WHERE id = ?`).run(
    req.authUser!.id
  );
  writeAuditLog(db, {
    actorType: 'USER',
    actorId: req.authUser!.id,
    action: 'MFA_ENABLED',
    resourceType: 'USER',
    resourceId: req.authUser!.id,
  });

  res.json({ ok: true, mfaEnabled: true });
});
