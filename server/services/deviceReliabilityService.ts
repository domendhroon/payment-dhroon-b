import { DbInstance } from '../db/database.js';
import { createSecurityAlert, writeAuditLog } from './auditService.js';

export interface DeviceHealthSnapshot {
  deviceId: string;
  deviceUid: string;
  deviceName: string;
  status: string;
  isOnline: boolean;
  offlineDurationSec: number;
  offlineThresholdSec: number;
  pendingEventCount: number;
  lastHeartbeatAt: string | null;
  lastSuccessfulSyncAt: string | null;
  lastRebootAt: string | null;
  lastSyncError: string | null;
}

export function computeDeviceHealth(device: {
  id: string;
  device_uid: string;
  device_name: string;
  status: string;
  last_heartbeat_at: string | null;
  last_successful_sync_at: string | null;
  approved_at: string | null;
  created_at: string;
  offline_threshold_sec?: number;
  pending_event_count?: number;
  last_reboot_at?: string | null;
  last_sync_error?: string | null;
}, nowMs = Date.now()): DeviceHealthSnapshot {
  const threshold = device.offline_threshold_sec ?? 300;
  const referenceIso =
    device.last_heartbeat_at ||
    device.last_successful_sync_at ||
    device.approved_at ||
    device.created_at;
  const refMs = new Date(referenceIso).getTime();
  const safeRefMs = Number.isFinite(refMs) ? refMs : nowMs;
  const offlineDurationSec = Math.max(0, Math.floor((nowMs - safeRefMs) / 1000));
  const isOnline = device.status === 'ACTIVE' && offlineDurationSec < threshold;

  return {
    deviceId: device.id,
    deviceUid: device.device_uid,
    deviceName: device.device_name,
    status: device.status,
    isOnline,
    offlineDurationSec,
    offlineThresholdSec: threshold,
    pendingEventCount: device.pending_event_count ?? 0,
    lastHeartbeatAt: device.last_heartbeat_at,
    lastSuccessfulSyncAt: device.last_successful_sync_at,
    lastRebootAt: device.last_reboot_at ?? null,
    lastSyncError: device.last_sync_error ?? null,
  };
}

export function markDeviceSynced(
  db: DbInstance,
  deviceId: string,
  pendingEventCount?: number
): void {
  const nowIso = new Date().toISOString();
  if (typeof pendingEventCount === 'number') {
    db.prepare(
      `UPDATE android_devices
       SET last_successful_sync_at = ?, last_sync_at = ?, pending_event_count = ?,
           offline_alert_sent_at = NULL, last_sync_error = NULL, updated_at = ?
       WHERE id = ?`
    ).run(nowIso, nowIso, Math.max(0, pendingEventCount), nowIso, deviceId);
  } else {
    db.prepare(
      `UPDATE android_devices
       SET last_successful_sync_at = ?, last_sync_at = ?,
           offline_alert_sent_at = NULL, last_sync_error = NULL, updated_at = ?
       WHERE id = ?`
    ).run(nowIso, nowIso, nowIso, deviceId);
  }
}

export function evaluateOfflineDevices(
  db: DbInstance,
  nowMs = Date.now(),
  allowedBusinessIds?: string[]
): Array<{ deviceId: string; deviceUid: string; offlineDurationSec: number; alertId: string }> {
  if (allowedBusinessIds && allowedBusinessIds.length === 0) {
    return [];
  }
  const bizClause =
    allowedBusinessIds && allowedBusinessIds.length > 0
      ? ` AND business_id IN (${allowedBusinessIds.map(() => '?').join(',')})`
      : '';
  const queryParams = allowedBusinessIds && allowedBusinessIds.length > 0 ? allowedBusinessIds : [];

  const activeDevices = db
    .prepare(
      `SELECT id, business_id, device_uid, device_name, status, last_heartbeat_at,
              last_successful_sync_at, approved_at, created_at,
              offline_threshold_sec, offline_alert_sent_at, pending_event_count
       FROM android_devices
       WHERE status = 'ACTIVE'${bizClause}`
    )
    .all(...queryParams) as Array<{
    id: string;
    business_id: string;
    device_uid: string;
    device_name: string;
    status: string;
    last_heartbeat_at: string | null;
    last_successful_sync_at: string | null;
    approved_at: string | null;
    created_at: string;
    offline_threshold_sec: number;
    offline_alert_sent_at: string | null;
    pending_event_count: number;
  }>;

  const triggered: Array<{
    deviceId: string;
    deviceUid: string;
    offlineDurationSec: number;
    alertId: string;
  }> = [];
  const nowIso = new Date(nowMs).toISOString();

  for (const dev of activeDevices) {
    const snap = computeDeviceHealth(dev, nowMs);
    if (!snap.isOnline && !dev.offline_alert_sent_at) {
      const alertId = createSecurityAlert(db, {
        businessId: dev.business_id,
        deviceId: dev.id,
        alertType: 'DEVICE_OFFLINE',
        severity: snap.offlineDurationSec > dev.offline_threshold_sec * 3 ? 'HIGH' : 'MEDIUM',
        title: `Android gateway ${dev.device_name} (${dev.device_uid}) offline for ${snap.offlineDurationSec}s`,
        details: {
          offlineDurationSec: snap.offlineDurationSec,
          offlineThresholdSec: dev.offline_threshold_sec,
          pendingEventCount: dev.pending_event_count,
          lastHeartbeatAt: dev.last_heartbeat_at,
          lastSuccessfulSyncAt: dev.last_successful_sync_at,
        },
      });

      db.prepare(`UPDATE android_devices SET offline_alert_sent_at = ?, updated_at = ? WHERE id = ?`).run(
        nowIso,
        nowIso,
        dev.id
      );

      writeAuditLog(db, {
        businessId: dev.business_id,
        actorType: 'SYSTEM',
        action: 'DEVICE_OFFLINE_ALERT_TRIGGERED',
        resourceType: 'ANDROID_DEVICE',
        resourceId: dev.id,
        newState: {
          alertId,
          offlineDurationSec: snap.offlineDurationSec,
          thresholdSec: dev.offline_threshold_sec,
        },
      });

      triggered.push({
        deviceId: dev.id,
        deviceUid: dev.device_uid,
        offlineDurationSec: snap.offlineDurationSec,
        alertId,
      });
    }
  }

  return triggered;
}
