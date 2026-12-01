import { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { DbInstance, getDb } from '../db/database.js';
import { AuthUser } from '../db/types.js';
import { createSecurityAlert } from '../services/auditService.js';
import {
  buildDeviceCanonicalString,
  computeHmacSha256,
  decryptSecret,
  generateId,
  sha256Hex,
  timingSafeEqualStr,
  verifySessionToken,
} from '../utils/crypto.js';

export interface AuthenticatedDevice {
  id: string;
  businessId: string;
  deviceUid: string;
  deviceName: string;
  status: string;
}

export interface AuthenticatedIntegration {
  id: string;
  businessId: string;
  name: string;
  clientId: string;
}

declare global {
  namespace Express {
    interface Request {
      rawBody?: string;
      authUser?: AuthUser;
      sessionId?: string;
      authDevice?: AuthenticatedDevice;
      authIntegration?: AuthenticatedIntegration;
    }
  }
}

export function loadAuthUser(db: DbInstance, userId: string): AuthUser | null {
  const user = db
    .prepare('SELECT id, email, full_name, mfa_enabled, status FROM users WHERE id = ?')
    .get(userId) as
    | { id: string; email: string; full_name: string; mfa_enabled: number; status: string }
    | undefined;

  if (!user || user.status !== 'ACTIVE') return null;

  const roleRows = db
    .prepare(
      `SELECT r.name as role_name, ur.business_id, r.id as role_id
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ?`
    )
    .all(userId) as Array<{ role_name: string; business_id: string | null; role_id: string }>;

  const permRows = db
    .prepare(
      `SELECT DISTINCT p.code
       FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE ur.user_id = ?`
    )
    .all(userId) as Array<{ code: string }>;

  const isSuperAdmin = roleRows.some((r) => r.role_name === 'SUPER_ADMIN');
  const businessIds = Array.from(
    new Set(roleRows.map((r) => r.business_id).filter((id): id is string => Boolean(id)))
  );

  return {
    id: user.id,
    email: user.email,
    fullName: user.full_name,
    mfaEnabled: Boolean(user.mfa_enabled),
    status: user.status,
    roles: roleRows.map((r) => ({ roleName: r.role_name, businessId: r.business_id })),
    permissions: permRows.map((p) => p.code),
    isSuperAdmin,
    businessIds,
  };
}

export function requireUserAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing Bearer authentication token' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid or expired session token' });
    return;
  }

  const db = getDb();
  const session = db
    .prepare(
      `SELECT id, user_id, expires_at, revoked_at
       FROM user_sessions
       WHERE id = ? AND token_hash = ?`
    )
    .get(payload.sid, sha256Hex(token)) as
    | { id: string; user_id: string; expires_at: string; revoked_at: string | null }
    | undefined;

  if (!session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
    res.status(401).json({ error: 'SESSION_EXPIRED', message: 'Session revoked or expired' });
    return;
  }

  const authUser = loadAuthUser(db, session.user_id);
  if (!authUser) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Account inactive or unavailable' });
    return;
  }

  req.authUser = authUser;
  req.sessionId = session.id;
  next();
}

export function requirePermission(permissionCode: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required' });
      return;
    }
    if (user.isSuperAdmin || user.permissions.includes(permissionCode)) {
      next();
      return;
    }
    res.status(403).json({
      error: 'FORBIDDEN',
      message: `Missing required permission: ${permissionCode}`,
    });
  };
}

export function enforceBusinessAccess(
  req: Request,
  res: Response,
  targetBusinessId: string | undefined | null
): { allowed: boolean; scopedBusinessId: string | null } {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required' });
    return { allowed: false, scopedBusinessId: null };
  }

  if (user.isSuperAdmin) {
    return { allowed: true, scopedBusinessId: targetBusinessId || null };
  }

  if (!targetBusinessId) {
    if (user.businessIds.length === 1) {
      return { allowed: true, scopedBusinessId: user.businessIds[0] };
    }
    if (user.businessIds.length === 0) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'No business assigned to user' });
      return { allowed: false, scopedBusinessId: null };
    }
    return { allowed: true, scopedBusinessId: null };
  }

  if (!user.businessIds.includes(targetBusinessId)) {
    const db = getDb();
    createSecurityAlert(db, {
      businessId: targetBusinessId,
      alertType: 'TENANT_ISOLATION_VIOLATION',
      severity: 'HIGH',
      title: `Cross-tenant access blocked for user ${user.email}`,
      details: {
        userId: user.id,
        attemptedBusinessId: targetBusinessId,
        allowedBusinessIds: user.businessIds,
      },
    });
    res.status(403).json({
      error: 'TENANT_FORBIDDEN',
      message: 'Access denied to requested business tenant',
    });
    return { allowed: false, scopedBusinessId: null };
  }

  return { allowed: true, scopedBusinessId: targetBusinessId };
}

export function requireDeviceHmac(req: Request, res: Response, next: NextFunction): void {
  const deviceHeader = String(req.headers['x-device-id'] || '').trim();
  const timestampHeader = String(req.headers['x-timestamp'] || '').trim();
  const nonceHeader = String(req.headers['x-nonce'] || '').trim();
  const signatureHeader = String(req.headers['x-signature'] || '').trim().toLowerCase();

  if (!deviceHeader || !timestampHeader || !nonceHeader || !signatureHeader) {
    res.status(401).json({
      error: 'DEVICE_AUTH_MISSING',
      message: 'Missing required HMAC headers: X-Device-Id, X-Timestamp, X-Nonce, X-Signature',
    });
    return;
  }

  if (nonceHeader.length < 12 || nonceHeader.length > 128) {
    res.status(401).json({ error: 'INVALID_NONCE', message: 'X-Nonce length invalid' });
    return;
  }

  const tsMs = Number(timestampHeader);
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > env.hmacTimestampWindowMs) {
    res.status(401).json({
      error: 'TIMESTAMP_OUT_OF_WINDOW',
      message: 'X-Timestamp outside allowed 5-minute replay tolerance window',
    });
    return;
  }

  const db = getDb();
  const device = db
    .prepare(
      `SELECT id, business_id, device_uid, device_name, status, device_secret_enc
       FROM android_devices
       WHERE id = ? OR device_uid = ?`
    )
    .get(deviceHeader, deviceHeader) as
    | {
        id: string;
        business_id: string;
        device_uid: string;
        device_name: string;
        status: string;
        device_secret_enc: string;
      }
    | undefined;

  if (!device) {
    res.status(401).json({ error: 'DEVICE_UNKNOWN', message: 'Unknown device identifier' });
    return;
  }

  if (device.status === 'REVOKED') {
    createSecurityAlert(db, {
      businessId: device.business_id,
      deviceId: device.id,
      alertType: 'REVOKED_DEVICE_ACCESS_ATTEMPT',
      severity: 'HIGH',
      title: `Revoked device ${device.device_uid} attempted API access`,
      details: { path: req.originalUrl, ip: req.ip },
    });
    res.status(403).json({
      error: 'DEVICE_REVOKED',
      message: 'Device has been revoked by administrator',
    });
    return;
  }

  if (device.status === 'SUSPENDED') {
    res.status(403).json({
      error: 'DEVICE_SUSPENDED',
      message: 'Device is temporarily suspended',
    });
    return;
  }

  // Allow PENDING_APPROVAL only on GET /api/v1/devices/status
  const isStatusEndpoint = req.path === '/status' || req.originalUrl.endsWith('/devices/status');
  if (device.status === 'PENDING_APPROVAL' && !isStatusEndpoint) {
    res.status(403).json({
      error: 'DEVICE_PENDING_APPROVAL',
      message: 'Device is awaiting administrator approval',
    });
    return;
  }

  let secret: string;
  try {
    secret = decryptSecret(device.device_secret_enc);
  } catch {
    res.status(500).json({ error: 'DEVICE_SECRET_ERROR', message: 'Device credential unavailable' });
    return;
  }

  const canonical = buildDeviceCanonicalString({
    method: req.method,
    pathWithQuery: req.originalUrl,
    timestamp: timestampHeader,
    nonce: nonceHeader,
    rawBody: req.rawBody ?? '',
  });

  const expectedSig = computeHmacSha256(secret, canonical).toLowerCase();
  if (!timingSafeEqualStr(signatureHeader, expectedSig)) {
    createSecurityAlert(db, {
      businessId: device.business_id,
      deviceId: device.id,
      alertType: 'DEVICE_HMAC_INVALID',
      severity: 'HIGH',
      title: `Invalid HMAC signature from device ${device.device_uid}`,
      details: { path: req.originalUrl, ip: req.ip },
    });
    res.status(401).json({
      error: 'INVALID_HMAC_SIGNATURE',
      message: 'HMAC signature verification failed',
    });
    return;
  }

  // Nonce replay check (unique constraint on device_id + nonce)
  try {
    db.prepare(
      `INSERT INTO device_nonces (id, device_id, nonce, timestamp_ms) VALUES (?, ?, ?, ?)`
    ).run(generateId('nnc'), device.id, nonceHeader, tsMs);
  } catch {
    createSecurityAlert(db, {
      businessId: device.business_id,
      deviceId: device.id,
      alertType: 'DEVICE_NONCE_REPLAY',
      severity: 'CRITICAL',
      title: `Nonce replay detected for device ${device.device_uid}`,
      details: { nonce: nonceHeader, path: req.originalUrl },
    });
    res.status(401).json({
      error: 'NONCE_REPLAY_DETECTED',
      message: 'Request nonce has already been consumed',
    });
    return;
  }

  req.authDevice = {
    id: device.id,
    businessId: device.business_id,
    deviceUid: device.device_uid,
    deviceName: device.device_name,
    status: device.status,
  };
  next();
}

export function requireIntegrationApiKey(req: Request, res: Response, next: NextFunction): void {
  const apiKey =
    (req.headers['x-api-key'] as string | undefined)?.trim() ||
    (req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice('Bearer '.length).trim()
      : '');

  if (!apiKey) {
    res.status(401).json({
      error: 'INTEGRATION_AUTH_REQUIRED',
      message: 'Provide integration API key via X-Api-Key header',
    });
    return;
  }

  const db = getDb();
  const integration = db
    .prepare(
      `SELECT i.id, i.business_id, i.name, i.client_id, i.is_active, b.status as business_status
       FROM integrations i
       JOIN businesses b ON b.id = i.business_id
       WHERE i.api_key_hash = ?`
    )
    .get(sha256Hex(apiKey)) as
    | {
        id: string;
        business_id: string;
        name: string;
        client_id: string;
        is_active: number;
        business_status: string;
      }
    | undefined;

  if (!integration || !integration.is_active || integration.business_status !== 'ACTIVE') {
    res.status(401).json({
      error: 'INVALID_API_KEY',
      message: 'Invalid or inactive integration API key',
    });
    return;
  }

  req.authIntegration = {
    id: integration.id,
    businessId: integration.business_id,
    name: integration.name,
    clientId: integration.client_id,
  };
  next();
}
