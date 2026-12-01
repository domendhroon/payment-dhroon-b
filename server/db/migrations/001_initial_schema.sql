-- Forward-only migration 001: Dhroon PayLedger Core Relational Schema (SQLite)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  mfa_enabled INTEGER NOT NULL DEFAULT 0,
  mfa_secret_enc TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED', 'LOCKED')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS permissions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS businesses (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'ARCHIVED')),
  default_currency TEXT NOT NULL DEFAULT 'BDT',
  payment_settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  business_id TEXT REFERENCES businesses(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_roles_unique
  ON user_roles(user_id, role_id, COALESCE(business_id, '__GLOBAL__'));

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payment_providers (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL CHECK (provider_type IN ('MFS', 'BANK', 'QR', 'CASH', 'OTHER')),
  sms_senders_json TEXT NOT NULL DEFAULT '[]',
  parsing_rules_json TEXT NOT NULL DEFAULT '[]',
  txid_regex TEXT NOT NULL DEFAULT '^[A-Z0-9]{6,24}$',
  supported_tx_types_json TEXT NOT NULL DEFAULT '[]',
  currency TEXT NOT NULL DEFAULT 'BDT',
  verification_capabilities_json TEXT NOT NULL DEFAULT '{"sms_evidence":true,"official_api":false}',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS android_devices (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  device_uid TEXT NOT NULL UNIQUE,
  device_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REVOKED')),
  pairing_token_hash TEXT,
  pairing_token_expires_at TEXT,
  device_secret_enc TEXT NOT NULL,
  device_secret_version INTEGER NOT NULL DEFAULT 1,
  sim_info_json TEXT NOT NULL DEFAULT '[]',
  health_json TEXT NOT NULL DEFAULT '{}',
  app_version TEXT,
  last_heartbeat_at TEXT,
  last_sync_at TEXT,
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  revoked_by TEXT REFERENCES users(id),
  revoked_at TEXT,
  revocation_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS device_nonces (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES android_devices(id) ON DELETE CASCADE,
  nonce TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (device_id, nonce)
);

CREATE INDEX IF NOT EXISTS idx_device_nonces_created ON device_nonces(created_at);

CREATE TABLE IF NOT EXISTS device_pairing_tokens (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_by TEXT REFERENCES users(id),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by_device_id TEXT REFERENCES android_devices(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS receiving_accounts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES payment_providers(id) ON DELETE RESTRICT,
  device_id TEXT REFERENCES android_devices(id) ON DELETE SET NULL,
  account_number TEXT NOT NULL,
  account_holder_name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('PERSONAL', 'AGENT', 'MERCHANT', 'BANK_ACCOUNT')),
  sim_slot INTEGER,
  verification_status TEXT NOT NULL DEFAULT 'VERIFIED' CHECK (verification_status IN ('UNVERIFIED', 'VERIFIED', 'SUSPENDED')),
  is_active INTEGER NOT NULL DEFAULT 1,
  daily_limit_minor INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (provider_id, account_number)
);

CREATE TABLE IF NOT EXISTS integrations (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  client_id TEXT NOT NULL UNIQUE,
  api_key_hash TEXT NOT NULL UNIQUE,
  api_key_prefix TEXT NOT NULL,
  webhook_url TEXT,
  webhook_secret_enc TEXT,
  webhook_secret_prev_enc TEXT,
  webhook_secret_rotated_at TEXT,
  allowed_events_json TEXT NOT NULL DEFAULT '["invoice.paid","invoice.rejected","invoice.expired","payment.manual_pending"]',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  integration_id TEXT REFERENCES integrations(id) ON DELETE SET NULL,
  invoice_ref TEXT NOT NULL UNIQUE,
  business_ref TEXT NOT NULL,
  external_ref TEXT,
  customer_ref TEXT,
  expected_amount_minor INTEGER NOT NULL CHECK (expected_amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'BDT',
  provider_id TEXT REFERENCES payment_providers(id) ON DELETE RESTRICT,
  receiving_account_id TEXT REFERENCES receiving_accounts(id) ON DELETE RESTRICT,
  payment_channel TEXT NOT NULL DEFAULT 'MFS_TRANSFER' CHECK (payment_channel IN ('MFS_TRANSFER', 'BANK_TRANSFER', 'COD')),
  status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN (
    'UNPAID', 'VERIFICATION_PENDING', 'AUTO_VERIFICATION_PENDING',
    'MANUAL_VERIFICATION_PENDING', 'PAID', 'FAILED', 'REJECTED',
    'EXPIRED', 'OVERPAID', 'REVERSED'
  )),
  idempotency_key TEXT,
  payment_instructions_json TEXT NOT NULL DEFAULT '{}',
  expires_at TEXT NOT NULL,
  paid_at TEXT,
  settled_transaction_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_idempotency
  ON invoices(business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_business_status ON invoices(business_id, status);

CREATE TABLE IF NOT EXISTS invoice_status_history (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  reason TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sms_events (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES android_devices(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  provider_id TEXT REFERENCES payment_providers(id) ON DELETE SET NULL,
  receiving_account_id TEXT REFERENCES receiving_accounts(id) ON DELETE SET NULL,
  sms_hash TEXT NOT NULL,
  dedup_fingerprint TEXT NOT NULL,
  sender_address TEXT NOT NULL,
  raw_body_enc TEXT NOT NULL,
  parsed_json TEXT NOT NULL DEFAULT '{}',
  received_at TEXT NOT NULL,
  ingested_at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL DEFAULT 'INGESTED' CHECK (status IN ('INGESTED', 'PARSED', 'DUPLICATE', 'UNPARSED', 'FAILED')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_device_hash ON sms_events(device_id, sms_hash);
CREATE INDEX IF NOT EXISTS idx_sms_dedup_fingerprint ON sms_events(business_id, dedup_fingerprint);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES payment_providers(id) ON DELETE RESTRICT,
  receiving_account_id TEXT NOT NULL REFERENCES receiving_accounts(id) ON DELETE RESTRICT,
  device_id TEXT REFERENCES android_devices(id) ON DELETE SET NULL,
  sms_event_id TEXT REFERENCES sms_events(id) ON DELETE SET NULL,
  invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
  sender_number TEXT,
  external_tx_id TEXT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'BDT',
  tx_type TEXT NOT NULL,
  tx_status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (tx_status IN (
    'RECEIVED', 'MATCHED', 'VERIFIED', 'MANUAL_REVIEW', 'REJECTED', 'REVERSED', 'DUPLICATE_BLOCKED'
  )),
  verification_status TEXT NOT NULL DEFAULT 'UNMATCHED' CHECK (verification_status IN (
    'UNMATCHED', 'AUTO_VERIFIED', 'MANUAL_VERIFIED', 'FLAGGED', 'REJECTED'
  )),
  fraud_score INTEGER NOT NULL DEFAULT 0,
  fraud_flags_json TEXT NOT NULL DEFAULT '[]',
  tx_timestamp TEXT NOT NULL,
  sms_received_at TEXT NOT NULL,
  settled_invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Enforce that one TxID per provider + receiving account can only exist once
CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_unique_provider_account_txid
  ON transactions(provider_id, receiving_account_id, external_tx_id)
  WHERE external_tx_id IS NOT NULL;

-- Enforce that one transaction can never settle multiple invoices
CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_unique_settled_invoice
  ON transactions(settled_invoice_id)
  WHERE settled_invoice_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tx_lookup ON transactions(business_id, provider_id, external_tx_id);

CREATE TABLE IF NOT EXISTS payment_attempts (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES payment_providers(id) ON DELETE RESTRICT,
  receiving_account_id TEXT REFERENCES receiving_accounts(id) ON DELETE RESTRICT,
  sender_number TEXT NOT NULL,
  submitted_tx_id TEXT,
  submitted_amount_minor INTEGER NOT NULL CHECK (submitted_amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'BDT',
  attempt_mode TEXT NOT NULL CHECK (attempt_mode IN ('AUTO', 'MANUAL', 'COD')),
  status TEXT NOT NULL,
  matched_transaction_id TEXT REFERENCES transactions(id) ON DELETE SET NULL,
  reviewed_by TEXT REFERENCES users(id),
  review_reason TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS transaction_adjustments (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('REVERSAL', 'DISPUTE_HOLD', 'MANUAL_CORRECTION')),
  reason TEXT NOT NULL,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  target_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED', 'DEAD_LETTER')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_http_status INTEGER,
  last_error TEXT,
  response_body TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (integration_id, event_id)
);

CREATE TABLE IF NOT EXISTS security_alerts (
  id TEXT PRIMARY KEY,
  business_id TEXT REFERENCES businesses(id) ON DELETE SET NULL,
  device_id TEXT REFERENCES android_devices(id) ON DELETE SET NULL,
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  title TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
  resolved_by TEXT REFERENCES users(id),
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  business_id TEXT REFERENCES businesses(id) ON DELETE SET NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  previous_state_json TEXT,
  new_state_json TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_business_created ON audit_logs(business_id, created_at);
