import { DbInstance } from '../db/database.js';
import { generateId } from '../utils/crypto.js';

export interface AuditInput {
  businessId?: string | null;
  actorType: 'USER' | 'DEVICE' | 'INTEGRATION' | 'SYSTEM';
  actorId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  previousState?: unknown;
  newState?: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export function writeAuditLog(db: DbInstance, input: AuditInput): string {
  const id = generateId('aud');
  db.prepare(
    `INSERT INTO audit_logs (
      id, business_id, actor_type, actor_id, action, resource_type, resource_id,
      previous_state_json, new_state_json, ip_address, user_agent
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.businessId ?? null,
    input.actorType,
    input.actorId ?? null,
    input.action,
    input.resourceType,
    input.resourceId ?? null,
    input.previousState !== undefined ? JSON.stringify(input.previousState) : null,
    input.newState !== undefined ? JSON.stringify(input.newState) : null,
    input.ipAddress ?? null,
    input.userAgent ?? null
  );
  return id;
}

export interface SecurityAlertInput {
  businessId?: string | null;
  deviceId?: string | null;
  alertType: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  title: string;
  details?: Record<string, unknown>;
}

export function createSecurityAlert(db: DbInstance, input: SecurityAlertInput): string {
  const id = generateId('sec');
  db.prepare(
    `INSERT INTO security_alerts (
      id, business_id, device_id, alert_type, severity, title, details_json, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN')`
  ).run(
    id,
    input.businessId ?? null,
    input.deviceId ?? null,
    input.alertType,
    input.severity,
    input.title,
    JSON.stringify(input.details ?? {})
  );
  return id;
}
