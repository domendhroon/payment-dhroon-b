# Dhroon PayLedger — Complete Architecture, Database ERD, API & Security Documentation

## 1. Project Audit Summary (Initial State Discovered)
Upon auditing the repository before development:
- **Runtime & Stack**: Node.js `v22.23.5`, TypeScript, Express `4.21.2`, Vite `8.3.0`, React `19.0.1`, Tailwind CSS `v4.3.3`.
- **Initial State**: The repository contained only the blank Vite/React frontend template (`src/App.tsx`, `src/main.tsx`, `src/index.css`, `index.html`, `package.json`, `tsconfig.json`, `vite.config.ts`). There was **no** `server.ts`, **no** database schema or migrations, **no** authentication/RBAC, **no** payment/invoice/transaction engines, **no** Android HMAC gateway, **no** external integration or webhook system, **no** automated tests, and **no** Docker/VPS deployment scripts.
- **Action Taken**: Built the complete modular PayLedger Backend platform in `/server/*` mounted via `/server.ts`, added forward-only migrations for both SQLite (embedded preview/testing) and PostgreSQL 16 (production VPS), built an automated Vitest + Supertest security/integration suite, added Docker + Nginx + Ubuntu 24.04 VPS scripts, and built an Admin Operations Console in `/src/*`.

---

## 2. Database ERD (Core Relations)
```
businesses (1) ──< (N) user_roles >── (1) roles ──< (N) role_permissions >── (1) permissions
businesses (1) ──< (N) android_devices ──< (N) device_nonces
businesses (1) ──< (N) receiving_accounts >── (1) payment_providers
android_devices (1) ──< (N) receiving_accounts
businesses (1) ──< (N) integrations ──< (N) webhook_deliveries
businesses (1) ──< (N) invoices ──< (N) invoice_status_history
invoices (1) ──< (N) payment_attempts
android_devices (1) ──< (N) sms_events ──< (1) transactions
transactions (0..1) ──> (0..1) invoices [UNIQUE settled_invoice_id & UNIQUE (provider_id, receiving_account_id, external_tx_id)]
transactions (1) ──< (N) transaction_adjustments
businesses (1) ──< (N) security_alerts
businesses (1) ──< (N) audit_logs
```

---

## 3. Android Mobile API Contract (HMAC-SHA256 Protocol)
### Canonical Signing Specification
Every authenticated Android device request (`status`, `heartbeat`, `config`, `sms/events`, `sms/events/batch`) MUST include:
- `X-Device-Id`: Device `id` or `deviceUid`
- `X-Timestamp`: Unix epoch milliseconds (`Date.now()`), validated within `±300,000 ms`
- `X-Nonce`: Unique random string (12–128 chars), persisted in `device_nonces` to prevent replay
- `X-Signature`: Lowercase hex `HMAC-SHA256(deviceHmacSecret, canonicalString)`

Where `canonicalString` is:
```
<HTTP_METHOD>\n<ORIGINAL_PATH_WITH_QUERY>\n<X-Timestamp>\n<X-Nonce>\n<SHA256_HEX(rawJsonBodyOrEmpty)>
```

### Device Endpoints
- `POST /api/v1/devices/enroll` — Public (requires short-lived admin `pairingToken`). Returns `deviceId`, `status: "PENDING_APPROVAL"`, and one-time `hmacSecret`.
- `GET /api/v1/devices/status` — HMAC auth (allowed even in `PENDING_APPROVAL`). Returns current approval/revocation state.
- `POST /api/v1/devices/heartbeat` — HMAC auth (`ACTIVE` only). Updates `last_heartbeat_at`, `pending_event_count`, `last_reboot_at`, `last_sync_error`, clears `offline_alert_sent_at`, and returns computed `health` (`isOnline`, `offlineDurationSec`, `offlineThresholdSec`).
- `GET /api/v1/devices/config` — HMAC auth (`ACTIVE` only). Returns assigned receiving accounts and active provider SMS rules.
- `POST /api/v1/sms/events` — HMAC auth (`ACTIVE` only). Delayed-safe SMS ingestion accepting historical `receivedAt` (plus optional `capturedAt` and `retryCount`), preserving original timestamps alongside server `ingested_at`, and enforcing idempotent deduplication (`clientEventId` + `sms_hash` + cross-device TxID).
- `POST /api/v1/sms/events/batch` — HMAC auth (`ACTIVE` only). Batch SMS ingestion (1–100 items) with per-item `syncStatus` & `paymentStatus` acknowledgment and remaining `pendingEventCount` tracking.

Revoked devices receive `403 DEVICE_REVOKED` and trigger a `REVOKED_DEVICE_ACCESS_ATTEMPT` security alert.

---

## 4. External Integration API (`/api/v1/integrations/ext/*`)
Authenticated via `X-Api-Key: pl_live_...` (SHA-256 hashed in DB, strictly scoped to `integration.business_id`):
- `POST /api/v1/integrations/ext/invoices` (supports `Idempotency-Key` header or `idempotencyKey` body field)
- `GET /api/v1/integrations/ext/invoices/:invoiceRef`
- `POST /api/v1/integrations/ext/invoices/:invoiceRef/attempts` (submits customer payment attempt; TxID optional -> without TxID queues `MANUAL_VERIFICATION_PENDING` / `REVIEW_REQUIRED`; with TxID enforces Provider + Verified Receiving Account + Exact Normalized Sender + Exact Normalized TxID + Full Amount + Currency + `INCOMING` direction + Uniqueness + Fraud Risk checks)
- `GET /api/v1/integrations/ext/invoices/:invoiceRef/status` (returns both workflow `status` and canonical `payment_status`)
- `GET /api/v1/integrations/ext/transactions/:txId`
- `PUT /api/v1/integrations/ext/webhook` (SSRF-protected URL configuration)
- `POST /api/v1/integrations/ext/webhook/rotate-secret`
- `GET /api/v1/integrations/ext/webhooks/deliveries`

---

## 5. Webhook Verification Contract
Outbound webhooks include:
- `X-PayLedger-Event-Id`: Unique event ID for idempotency
- `X-PayLedger-Event-Type`: e.g. `invoice.paid`, `invoice.rejected`, `invoice.expired`, `payment.manual_pending`
- `X-PayLedger-Timestamp`: Unix epoch seconds
- `X-PayLedger-Signature`: `t=<unix_sec>,v1=<hmac_sha256_hex>` where signed string is `${timestamp}.${rawJsonBody}`

Clients MUST reject timestamps older than 300 seconds and verify `v1` using timing-safe comparison.

---

## 6. Security Controls Summary
- `scrypt` password hashing with 16-byte per-user salt (`N=16384, r=8, p=1`) + optional RFC 6238 TOTP MFA.
- AES-256-GCM field encryption for device HMAC secrets, MFA secrets, webhook secrets, and raw SMS payloads.
- Timing-safe HMAC verification (`crypto.timingSafeEqual`) + nonce table replay protection + 5-minute request `X-Timestamp` window (independent from historical SMS `receivedAt`).
- Strict SQLite `BEGIN IMMEDIATE` / DB-level unique constraints (`idx_tx_unique_provider_account_txid`, `idx_tx_unique_settled_invoice`, `idx_sms_device_client_event`) preventing double settlement under concurrency.
- Strict multi-tenant isolation (`enforceBusinessAccess` + security alerting on cross-tenant attempts).
- SSRF validation blocking loopback, private IPv4/IPv6 ranges, and cloud metadata endpoints (`169.254.169.254`).
- Sliding-window rate limiting, Helmet headers, strict origin-validated CORS, and Zod request validation.

---

## 7. Reliability, Status Separation & Critical Physical Limitation (Migration 002)
- **Separated Status Models**:
  - **SMS Sync Status (`syncStatus`)**: `SYNCED`, `DUPLICATE`, `UNPARSED`, `FAILED`.
  - **Canonical Payment Status (`paymentStatus`)**: `PENDING_VERIFICATION`, `REVIEW_REQUIRED`, `SUCCESSFUL`, `REJECTED`, `DUPLICATE`.
  - Successful SMS ingestion (`syncStatus: "SYNCED"`) **never** marks a payment `SUCCESSFUL` on its own; only backend verification rules (or authorized manual review) can grant `SUCCESSFUL`.
- **Outgoing Transaction Protection**: `smsParserService` classifies transaction direction (`INCOMING` vs `OUTGOING` vs `UNKNOWN`). Outgoing transfers (`Cash Out`, `Send Money to`) are marked `REJECTED` and blocked from settling invoices.
- **Delayed SMS & Exponential Backoff**: `ResilientDeviceSyncClient` persists captured SMS in an outbox surviving app termination and device reboot, retries transient network/5xx failures with exponential backoff, signs uploads with fresh `X-Timestamp` / `X-Nonce` at sync time, and preserves original `receivedAt` + `capturedAt` + server `ingestedAt` (`isDelayed: true` when delayed > 120s).
- **Offline Device Monitoring**: `evaluateOfflineDevices` sweeps active devices every 15s (and on demand via `POST /api/v1/admin/devices/check-offline`) against configurable `offline_threshold_sec` (`PATCH /api/v1/admin/devices/:id`), emitting `DEVICE_OFFLINE` alerts once per outage and clearing when heartbeats/syncs resume.
- **Critical Limitation (Powered-Off Phone & Carrier Retention)**: A powered-off Android phone cannot capture an SMS while it is turned off. When the phone restarts, if the mobile carrier delivers the queued SMS then, the gateway captures and queues it for sync. Carrier SMS retention windows and delivery timing are outside the application's control.

