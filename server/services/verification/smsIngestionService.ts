import { DbInstance, withImmediateTransaction } from '../../db/database.js';
import { PaymentStatus, SmsSyncStatus } from '../../db/types.js';
import { encryptSecret, generateId, sha256Hex } from '../../utils/crypto.js';
import { createSecurityAlert } from '../auditService.js';
import { parseSmsWithProviders } from '../smsParserService.js';
import { evaluateAutoMatchInsideTx } from './invoiceAttemptService.js';

export interface IngestSmsInput {
  deviceId: string;
  businessId: string;
  senderAddress: string;
  body: string;
  receivedAt: string;
  capturedAt?: string | null;
  clientEventId?: string | null;
  retryCount?: number;
  simSlot?: number | null;
  hintedProviderCode?: string;
}

export interface IngestSmsResult {
  smsEventId: string;
  status: string;
  syncStatus: SmsSyncStatus;
  paymentStatus: PaymentStatus;
  isDelayed: boolean;
  receivedAt: string;
  ingestedAt: string;
  transactionId: string | null;
  autoSettledInvoiceId: string | null;
}

export function ingestSmsAndEvaluate(db: DbInstance, input: IngestSmsInput): IngestSmsResult {
  const receivedMs = Date.parse(input.receivedAt);
  if (!Number.isFinite(receivedMs)) {
    throw new Error('INVALID_RECEIVED_AT_TIMESTAMP');
  }
  const nowMs = Date.now();
  if (receivedMs > nowMs + 5 * 60 * 1000) {
    throw new Error('FUTURE_RECEIVED_AT_TIMESTAMP');
  }
  const ingestedAt = new Date(nowMs).toISOString();
  const isDelayed = nowMs - receivedMs > 120_000;
  const capturedAt = input.capturedAt || input.receivedAt;
  const retryCount = Math.max(0, input.retryCount ?? 0);

  return withImmediateTransaction(db, () => {
    if (input.clientEventId) {
      const existingByClientId = db
        .prepare(
          `SELECT id, status, sync_status, received_at, ingested_at
           FROM sms_events WHERE device_id = ? AND client_event_id = ?`
        )
        .get(input.deviceId, input.clientEventId) as
        | { id: string; status: string; sync_status: SmsSyncStatus; received_at: string; ingested_at: string }
        | undefined;
      if (existingByClientId) {
        return {
          smsEventId: existingByClientId.id,
          status: 'DUPLICATE_DEVICE_SMS',
          syncStatus: 'DUPLICATE',
          paymentStatus: 'DUPLICATE',
          isDelayed,
          receivedAt: existingByClientId.received_at,
          ingestedAt: existingByClientId.ingested_at,
          transactionId: null,
          autoSettledInvoiceId: null,
        };
      }
    }

    const smsHash = sha256Hex(`${input.senderAddress}|${input.body.trim()}|${input.receivedAt}`);

    const existingDeviceSms = db
      .prepare('SELECT id, status, received_at, ingested_at FROM sms_events WHERE device_id = ? AND sms_hash = ?')
      .get(input.deviceId, smsHash) as
      | { id: string; status: string; received_at: string; ingested_at: string }
      | undefined;

    if (existingDeviceSms) {
      return {
        smsEventId: existingDeviceSms.id,
        status: 'DUPLICATE_DEVICE_SMS',
        syncStatus: 'DUPLICATE',
        paymentStatus: 'DUPLICATE',
        isDelayed,
        receivedAt: existingDeviceSms.received_at,
        ingestedAt: existingDeviceSms.ingested_at,
        transactionId: null,
        autoSettledInvoiceId: null,
      };
    }

    const parsed = parseSmsWithProviders(
      db,
      input.senderAddress,
      input.body,
      input.hintedProviderCode
    );

    const smsEventId = generateId('sms');
    const encryptedRawBody = encryptSecret(input.body);

    if (!parsed.matched || !parsed.providerId || !parsed.amountMinor || !parsed.externalTxId) {
      db.prepare(
        `INSERT INTO sms_events (
          id, device_id, business_id, client_event_id, sms_hash, dedup_fingerprint, sender_address,
          raw_body_enc, parsed_json, received_at, captured_at, ingested_at, status, sync_status, is_delayed, retry_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNPARSED', 'UNPARSED', ?, ?)`
      ).run(
        smsEventId,
        input.deviceId,
        input.businessId,
        input.clientEventId ?? null,
        smsHash,
        parsed.dedupFingerprint,
        input.senderAddress,
        encryptedRawBody,
        JSON.stringify(parsed),
        input.receivedAt,
        capturedAt,
        ingestedAt,
        isDelayed ? 1 : 0,
        retryCount
      );

      return {
        smsEventId,
        status: 'UNPARSED',
        syncStatus: 'UNPARSED',
        paymentStatus: 'REVIEW_REQUIRED',
        isDelayed,
        receivedAt: input.receivedAt,
        ingestedAt,
        transactionId: null,
        autoSettledInvoiceId: null,
      };
    }

    let receivingAccount = db
      .prepare(
        `SELECT id, sim_slot FROM receiving_accounts
         WHERE business_id = ? AND provider_id = ? AND device_id = ? AND is_active = 1 AND verification_status = 'VERIFIED'
         ORDER BY CASE WHEN sim_slot = ? THEN 0 ELSE 1 END, created_at ASC, rowid ASC
         LIMIT 1`
      )
      .get(input.businessId, parsed.providerId, input.deviceId, input.simSlot ?? -1) as
      | { id: string; sim_slot: number | null }
      | undefined;

    if (!receivingAccount) {
      receivingAccount = db
        .prepare(
          `SELECT id, sim_slot FROM receiving_accounts
           WHERE business_id = ? AND provider_id = ? AND is_active = 1 AND verification_status = 'VERIFIED'
           ORDER BY CASE WHEN device_id IS NULL THEN 0 ELSE 1 END, rowid ASC LIMIT 1`
        )
        .get(input.businessId, parsed.providerId) as typeof receivingAccount;
    }

    if (!receivingAccount) {
      db.prepare(
        `INSERT INTO sms_events (
          id, device_id, business_id, provider_id, client_event_id, sms_hash, dedup_fingerprint, sender_address,
          raw_body_enc, parsed_json, received_at, captured_at, ingested_at, status, sync_status, is_delayed, retry_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FAILED', 'FAILED', ?, ?)`
      ).run(
        smsEventId,
        input.deviceId,
        input.businessId,
        parsed.providerId,
        input.clientEventId ?? null,
        smsHash,
        parsed.dedupFingerprint,
        input.senderAddress,
        encryptedRawBody,
        JSON.stringify({ ...parsed, error: 'No active verified receiving account configured' }),
        input.receivedAt,
        capturedAt,
        ingestedAt,
        isDelayed ? 1 : 0,
        retryCount
      );
      return {
        smsEventId,
        status: 'NO_RECEIVING_ACCOUNT',
        syncStatus: 'FAILED',
        paymentStatus: 'REVIEW_REQUIRED',
        isDelayed,
        receivedAt: input.receivedAt,
        ingestedAt,
        transactionId: null,
        autoSettledInvoiceId: null,
      };
    }

    const existingTx = db
      .prepare(
        `SELECT id FROM transactions
         WHERE business_id = ? AND provider_id = ? AND external_tx_id = ?`
      )
      .get(input.businessId, parsed.providerId, parsed.externalTxId) as
      | { id: string }
      | undefined;

    if (existingTx) {
      db.prepare(
        `INSERT INTO sms_events (
          id, device_id, business_id, provider_id, receiving_account_id, client_event_id, sms_hash, dedup_fingerprint,
          sender_address, raw_body_enc, parsed_json, received_at, captured_at, ingested_at, status, sync_status, is_delayed, retry_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DUPLICATE', 'DUPLICATE', ?, ?)`
      ).run(
        smsEventId,
        input.deviceId,
        input.businessId,
        parsed.providerId,
        receivingAccount.id,
        input.clientEventId ?? null,
        smsHash,
        parsed.dedupFingerprint,
        input.senderAddress,
        encryptedRawBody,
        JSON.stringify({ ...parsed, duplicateOfTxId: existingTx.id }),
        input.receivedAt,
        capturedAt,
        ingestedAt,
        isDelayed ? 1 : 0,
        retryCount
      );

      return {
        smsEventId,
        status: 'DUPLICATE_TRANSACTION',
        syncStatus: 'DUPLICATE',
        paymentStatus: 'DUPLICATE',
        isDelayed,
        receivedAt: input.receivedAt,
        ingestedAt,
        transactionId: existingTx.id,
        autoSettledInvoiceId: null,
      };
    }

    const fraudFlags: string[] = [];
    let fraudScore = 0;
    if (!parsed.senderTrusted) {
      fraudFlags.push('UNTRUSTED_SMS_SENDER_ADDRESS');
      fraudScore += 75;
      createSecurityAlert(db, {
        businessId: input.businessId,
        deviceId: input.deviceId,
        alertType: 'UNTRUSTED_SMS_SENDER',
        severity: 'HIGH',
        title: `Untrusted SMS sender "${input.senderAddress}" for ${parsed.providerCode}`,
        details: {
          senderAddress: input.senderAddress,
          externalTxId: parsed.externalTxId,
          amountMinor: parsed.amountMinor,
        },
      });
    }
    if (parsed.txDirection !== 'INCOMING') {
      fraudFlags.push('NON_INCOMING_TX_DIRECTION');
    }

    db.prepare(
      `INSERT INTO sms_events (
        id, device_id, business_id, provider_id, receiving_account_id, client_event_id, sms_hash, dedup_fingerprint,
        sender_address, raw_body_enc, parsed_json, received_at, captured_at, ingested_at, status, sync_status, is_delayed, retry_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PARSED', 'SYNCED', ?, ?)`
    ).run(
      smsEventId,
      input.deviceId,
      input.businessId,
      parsed.providerId,
      receivingAccount.id,
      input.clientEventId ?? null,
      smsHash,
      parsed.dedupFingerprint,
      input.senderAddress,
      encryptedRawBody,
      JSON.stringify(parsed),
      input.receivedAt,
      capturedAt,
      ingestedAt,
      isDelayed ? 1 : 0,
      retryCount
    );

    const txId = generateId('tx');
    db.prepare(
      `INSERT INTO transactions (
        id, business_id, provider_id, receiving_account_id, device_id, sms_event_id,
        sender_number, external_tx_id, amount_minor, currency, tx_type, tx_direction, tx_status,
        verification_status, fraud_score, fraud_flags_json, tx_timestamp, sms_received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      txId,
      input.businessId,
      parsed.providerId,
      receivingAccount.id,
      input.deviceId,
      smsEventId,
      parsed.senderNumber,
      parsed.externalTxId,
      parsed.amountMinor,
      parsed.currency,
      parsed.txType || 'SEND_MONEY_RECEIVED',
      parsed.txDirection,
      parsed.txDirection !== 'INCOMING' ? 'REJECTED' : fraudScore >= 70 ? 'MANUAL_REVIEW' : 'RECEIVED',
      parsed.txDirection !== 'INCOMING' ? 'REJECTED' : fraudScore >= 70 ? 'FLAGGED' : 'UNMATCHED',
      fraudScore,
      JSON.stringify(fraudFlags),
      input.receivedAt,
      input.receivedAt
    );

    let autoSettledInvoiceId: string | null = null;
    let paymentStatus: PaymentStatus =
      parsed.txDirection !== 'INCOMING'
        ? 'REJECTED'
        : fraudScore >= 70
        ? 'REVIEW_REQUIRED'
        : 'PENDING_VERIFICATION';

    if (parsed.txDirection === 'INCOMING') {
      const waitingAttempt = db
        .prepare(
          `SELECT pa.id, pa.invoice_id
           FROM payment_attempts pa
           JOIN invoices i ON i.id = pa.invoice_id
           WHERE pa.business_id = ?
             AND pa.provider_id = ?
             AND pa.submitted_tx_id = ?
             AND pa.status = 'AUTO_VERIFICATION_PENDING'
             AND i.status = 'AUTO_VERIFICATION_PENDING'
           ORDER BY pa.created_at ASC, pa.rowid ASC
           LIMIT 1`
        )
        .get(input.businessId, parsed.providerId, parsed.externalTxId) as
        | { id: string; invoice_id: string }
        | undefined;

      if (waitingAttempt) {
        const matchRes = evaluateAutoMatchInsideTx(db, waitingAttempt.id);
        if (matchRes.outcome === 'AUTO_PAID') {
          autoSettledInvoiceId = waitingAttempt.invoice_id;
          paymentStatus = 'SUCCESSFUL';
        } else if (
          matchRes.outcome === 'MANUAL_VERIFICATION_PENDING' ||
          matchRes.outcome === 'OVERPAID_MANUAL_REVIEW' ||
          matchRes.outcome === 'REJECTED_AMOUNT_MISMATCH'
        ) {
          paymentStatus = 'REVIEW_REQUIRED';
        } else if (matchRes.outcome === 'FAILED') {
          paymentStatus = 'REJECTED';
        }
      }
    }

    return {
      smsEventId,
      status: 'PARSED',
      syncStatus: 'SYNCED',
      paymentStatus,
      isDelayed,
      receivedAt: input.receivedAt,
      ingestedAt,
      transactionId: txId,
      autoSettledInvoiceId,
    };
  });
}
