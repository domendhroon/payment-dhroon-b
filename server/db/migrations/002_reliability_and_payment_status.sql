-- Forward-only migration 002: Reliability, Offline Monitoring, Delayed SMS Sync & Canonical Payment Status

ALTER TABLE android_devices ADD COLUMN pending_event_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE android_devices ADD COLUMN last_successful_sync_at TEXT;
ALTER TABLE android_devices ADD COLUMN offline_threshold_sec INTEGER NOT NULL DEFAULT 300;
ALTER TABLE android_devices ADD COLUMN offline_alert_sent_at TEXT;
ALTER TABLE android_devices ADD COLUMN last_reboot_at TEXT;
ALTER TABLE android_devices ADD COLUMN last_sync_error TEXT;

ALTER TABLE sms_events ADD COLUMN client_event_id TEXT;
ALTER TABLE sms_events ADD COLUMN sync_status TEXT NOT NULL DEFAULT 'SYNCED';
ALTER TABLE sms_events ADD COLUMN is_delayed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sms_events ADD COLUMN captured_at TEXT;
ALTER TABLE sms_events ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_device_client_event
  ON sms_events(device_id, client_event_id)
  WHERE client_event_id IS NOT NULL;

ALTER TABLE transactions ADD COLUMN tx_direction TEXT NOT NULL DEFAULT 'INCOMING';

ALTER TABLE invoices ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION';
ALTER TABLE payment_attempts ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION';

-- Backfill canonical payment_status for any pre-existing records without altering existing data
UPDATE invoices SET payment_status = CASE
  WHEN status = 'PAID' THEN 'SUCCESSFUL'
  WHEN status IN ('MANUAL_VERIFICATION_PENDING', 'OVERPAID', 'FAILED') THEN 'REVIEW_REQUIRED'
  WHEN status IN ('REJECTED', 'EXPIRED', 'REVERSED') THEN 'REJECTED'
  ELSE 'PENDING_VERIFICATION'
END;

UPDATE payment_attempts SET payment_status = CASE
  WHEN status = 'PAID' THEN 'SUCCESSFUL'
  WHEN status IN ('MANUAL_VERIFICATION_PENDING', 'OVERPAID', 'FAILED') THEN 'REVIEW_REQUIRED'
  WHEN status = 'REJECTED' AND review_reason LIKE '%already used%' THEN 'DUPLICATE'
  WHEN status = 'REJECTED' THEN 'REJECTED'
  ELSE 'PENDING_VERIFICATION'
END;
