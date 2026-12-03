# Dhroon PayLedger — Android Device Pairing & SMS Gateway Integration Guide

This guide explains how administrators issue an **Android Pairing Token** and how the Android SMS Gateway application enrolls, authenticates with **HMAC-SHA256**, syncs delayed SMS events safely, and reports device health.

---

## 1. Workflow Overview

```
1. Admin issues a Pairing Token (POST /api/v1/admin/devices/pairing-token; valid until deleted)
2. Android App exchanges Pairing Token for deviceId + one-time hmacSecret (POST /api/v1/devices/enroll)
3. Device starts in PENDING_APPROVAL until Admin approves it (POST /api/v1/admin/devices/:id/approve)
4. Approved device polls config (GET /api/v1/devices/config), sends heartbeats, and uploads SMS events
```

> **Security Rule**: The `hmacSecret` is returned **once** during `/api/v1/devices/enroll`. Store it exclusively in Android Keystore / EncryptedSharedPreferences. Never log or transmit the raw secret again.

---

## 2. Step 1 — Issue Pairing Token (Admin Console or API)

From the Operations Console (**Android Phones & API -> Pair an Android Phone**) or via REST API:

```bash
curl -X POST https://payment.dhroon.xyz/api/v1/admin/devices/pairing-token \
  -H "Authorization: Bearer <ADMIN_JWT>" \
  -H "Content-Type: application/json" \
  -d '{
    "businessId": "biz_xxxxxxxx",
    "label": "Dhaka SIM Hub 01"
  }'
```

**Response (`201 Created`)**
```json
{
  "pairingTokenId": "ptok_1234abcd",
  "pairingToken": "plpair_9f82c1d0...",
  "expiresAt": null,
  "neverExpires": true,
  "businessId": "biz_xxxxxxxx"
}
```
- Pairing tokens remain valid until an administrator deletes them (`DELETE /api/v1/admin/devices/pairing-tokens/:id`).

---

## 3. Step 2 — Enroll the Android Device

The Android app submits the `pairingToken` along with a stable `deviceUid`, display name, app version, and SIM slot metadata:

```bash
curl -X POST https://payment.dhroon.xyz/api/v1/devices/enroll \
  -H "Content-Type: application/json" \
  -d '{
    "pairingToken": "plpair_9f82c1d0...",
    "deviceUid": "ANDROID-HARDWARE-UID-01",
    "deviceName": "Dhaka SIM Hub 01",
    "appVersion": "2.1.0",
    "simInfo": [
      { "slot": 0, "carrier": "Grameenphone", "number": "01711000001" },
      { "slot": 1, "carrier": "Robi", "number": "01811000002" }
    ]
  }'
```

**Response (`201 Created`)**
```json
{
  "deviceId": "dev_abc123",
  "businessId": "biz_xxxxxxxx",
  "deviceUid": "ANDROID-HARDWARE-UID-01",
  "status": "PENDING_APPROVAL",
  "hmacSecret": "<64-char-hex-secret>",
  "hmacAlgorithm": "HMAC-SHA256"
}
```

### Step 3 — Admin Approval
An authorized admin approves the enrolled device in **Devices & API -> Enrolled Android Devices** (or `POST /api/v1/admin/devices/:id/approve`). Until approved, `/status` succeeds, while `/heartbeat`, `/config`, and `/sms/events` remain blocked.

---

## 4. HMAC-SHA256 Request Signing Protocol

Every authenticated Android gateway request requires four headers:

| Header | Description |
| :--- | :--- |
| `X-Device-Id` | Returned `deviceId` (or `deviceUid`) |
| `X-Timestamp` | Current UTC epoch milliseconds (`Date.now()`), valid within `±300,000 ms` (5 min) |
| `X-Nonce` | Cryptographically random unique string (12–128 chars) per request |
| `X-Signature` | Lowercase hex `HMAC-SHA256(hmacSecret, canonicalString)` |

### Canonical String Format
```text
<HTTP_METHOD>\n<ORIGINAL_PATH_WITH_QUERY>\n<X-Timestamp>\n<X-Nonce>\n<SHA256_HEX_OF_RAW_BODY_OR_EMPTY>
```

### Kotlin / Android Reference Signing Example
```kotlin
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

fun signPayLedgerRequest(
    method: String,
    pathWithQuery: String,
    rawJsonBody: String,
    deviceId: String,
    hmacSecret: String
): Map<String, String> {
    val timestamp = System.currentTimeMillis().toString()
    val nonce = java.util.UUID.randomUUID().toString().replace("-", "")
    val bodyHash = MessageDigest.getInstance("SHA-256")
        .digest(rawJsonBody.toByteArray(StandardCharsets.UTF_8))
        .joinToString("") { "%02x".format(it) }

    val canonical = listOf(method.uppercase(), pathWithQuery, timestamp, nonce, bodyHash).joinToString("\n")
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(hmacSecret.toByteArray(StandardCharsets.UTF_8), "HmacSHA256"))
    val signature = mac.doFinal(canonical.toByteArray(StandardCharsets.UTF_8))
        .joinToString("") { "%02x".format(it) }

    return mapOf(
        "X-Device-Id" to deviceId,
        "X-Timestamp" to timestamp,
        "X-Nonce" to nonce,
        "X-Signature" to signature
    )
}
```

---

## 5. Heartbeat, Sync Config & SMS Ingestion Endpoints

### A. Device Status & Config
- `GET /api/v1/devices/status` — Poll approval/revocation status (`PENDING_APPROVAL`, `ACTIVE`, `REVOKED`).
- `GET /api/v1/devices/config` — Fetch assigned receiving accounts and active provider SMS sender rules.

### B. Device Heartbeat (`POST /api/v1/devices/heartbeat`)
Updates connectivity state, pending queue depth, reboot telemetry, and clears active offline alerts:
```json
{
  "appVersion": "2.1.0",
  "batteryPct": 92,
  "networkType": "4G",
  "isCharging": true,
  "pendingEventCount": 0,
  "lastRebootAt": "2026-12-01T14:00:00.000Z",
  "lastSyncError": null
}
```

### C. Delayed-Safe Single & Batch SMS Ingestion
- `POST /api/v1/sms/events`
- `POST /api/v1/sms/events/batch` (1–100 items per batch)

```json
{
  "pendingEventCount": 0,
  "events": [
    {
      "clientEventId": "android-evt-90812",
      "senderAddress": "bKash",
      "body": "You have received Tk 500.00 from 01711223344. Fee Tk 0.00. TrxID BK882299AA",
      "receivedAt": "2026-12-01T10:15:00.000Z",
      "capturedAt": "2026-12-01T10:15:01.000Z",
      "simSlot": 0,
      "retryCount": 2
    }
  ]
}
```

---

## 6. Reliability & Status Rules

- **Delayed SMS Preservation**: `receivedAt` may be hours in the past (after internet outage, backend downtime, or device reboot). Only sign `X-Timestamp` with the **current upload clock**; the backend preserves original `receivedAt`, `capturedAt`, and server `ingestedAt` (`isDelayed: true`).
- **Separated Statuses**: SMS response returns `syncStatus` (`SYNCED`, `DUPLICATE`, `UNPARSED`, `FAILED`) separately from `paymentStatus` (`PENDING_VERIFICATION`, `REVIEW_REQUIRED`, `SUCCESSFUL`, `REJECTED`, `DUPLICATE`).
- **Backend Authority**: Successful SMS upload (`syncStatus: "SYNCED"`) **never** approves a payment automatically. Only backend verification rules grant `SUCCESSFUL`.
- **Outgoing Protection**: Outgoing SMS such as `Cash Out` or `Send Money to` are classified `OUTGOING` and marked `REJECTED` so they cannot settle customer invoices.
- **Physical Device Limitation**: A powered-off Android phone cannot capture SMS while turned off. When restarted, if the carrier delivers the queued SMS then, the app captures and queues it for sync; carrier SMS retention and delivery timing are outside app control.
