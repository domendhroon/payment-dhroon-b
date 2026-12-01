import { DbInstance } from '../db/database.js';
import { TxDirection } from '../db/types.js';
import { normalizePhoneNumber, normalizeTxId, sha256Hex } from '../utils/crypto.js';

export interface ProviderParsingRule {
  name: string;
  txType: string;
  txDirection?: TxDirection;
  pattern: string;
  groups: {
    amount: number;
    sender: number;
    txId: number;
  };
}

export interface ProviderRecord {
  id: string;
  code: string;
  name: string;
  provider_type: string;
  sms_senders_json: string;
  parsing_rules_json: string;
  txid_regex: string;
  supported_tx_types_json: string;
  currency: string;
  is_active: number;
}

export interface ParsedSmsResult {
  matched: boolean;
  providerId: string | null;
  providerCode: string | null;
  txType: string | null;
  txDirection: TxDirection;
  amountMinor: number | null;
  currency: string;
  senderNumber: string | null;
  rawSenderNumber: string | null;
  externalTxId: string | null;
  ruleName: string | null;
  senderTrusted: boolean;
  dedupFingerprint: string;
}

const OUTGOING_PATTERNS: Array<{
  name: string;
  txType: string;
  pattern: RegExp;
}> = [
  {
    name: 'generic_cash_out',
    txType: 'CASH_OUT',
    pattern: /Cash\s*Out\s*(?:of)?\s*(?:Tk|BDT)\s*([0-9,]+(?:\.[0-9]{1,2})?)\s*to\s*([0-9A-Za-z+]+).*?(?:TrxID|TxnID|TxnId)[:\s]*([A-Z0-9]{6,24})/is,
  },
  {
    name: 'generic_send_money_out',
    txType: 'SEND_MONEY_OUT',
    pattern: /Send\s*Money\s*(?:of)?\s*(?:Tk|BDT)\s*([0-9,]+(?:\.[0-9]{1,2})?)\s*to\s*([0-9A-Za-z+]+).*?(?:TrxID|TxnID|TxnId)[:\s]*([A-Z0-9]{6,24})/is,
  },
  {
    name: 'generic_debit',
    txType: 'ACCOUNT_DEBIT',
    pattern: /(?:Debited|Withdrawn|Paid)\s*(?:Tk|BDT)\s*([0-9,]+(?:\.[0-9]{1,2})?).*?(?:to|A\/C)\s*([0-9A-Za-z*+\-]+).*?(?:TrxID|TxnID|Ref)[:\s]*([A-Z0-9\-]{6,24})/is,
  },
];

export function parseAmountToMinor(amountStr: string): number | null {
  const cleaned = amountStr.replace(/,/g, '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const [whole, frac = ''] = cleaned.split('.');
  const paddedFrac = frac.padEnd(2, '0');
  const minor = Number(whole) * 100 + Number(paddedFrac);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export function parseSmsWithProviders(
  db: DbInstance,
  senderAddress: string,
  body: string,
  hintedProviderCode?: string
): ParsedSmsResult {
  const providers = db
    .prepare('SELECT * FROM payment_providers WHERE is_active = 1')
    .all() as ProviderRecord[];

  const normalizedSenderAddr = senderAddress.trim().toLowerCase();

  // Order providers: hinted first, then sender-matched, then others
  const scoredProviders = providers
    .map((p) => {
      const senders = JSON.parse(p.sms_senders_json) as string[];
      const senderMatched = senders.some((s) => s.toLowerCase() === normalizedSenderAddr);
      const hintMatched = hintedProviderCode
        ? p.code.toUpperCase() === hintedProviderCode.toUpperCase()
        : false;
      const score = (hintMatched ? 10 : 0) + (senderMatched ? 5 : 0);
      return { provider: p, senderMatched, score };
    })
    .sort((a, b) => b.score - a.score);

  // First check incoming provider rules
  for (const { provider, senderMatched } of scoredProviders) {
    const rules = JSON.parse(provider.parsing_rules_json) as ProviderParsingRule[];
    const txidRegex = new RegExp(provider.txid_regex, 'i');

    for (const rule of rules) {
      const regex = new RegExp(rule.pattern, 'is');
      const match = body.match(regex);
      if (!match) continue;

      const rawAmount = match[rule.groups.amount];
      const rawSender = match[rule.groups.sender];
      const rawTxId = match[rule.groups.txId];

      const amountMinor = rawAmount ? parseAmountToMinor(rawAmount) : null;
      const externalTxId = rawTxId ? normalizeTxId(rawTxId) : null;
      const senderNumber = rawSender ? normalizePhoneNumber(rawSender) : null;

      if (!amountMinor || !externalTxId || !txidRegex.test(externalTxId)) {
        continue;
      }

      const direction: TxDirection = rule.txDirection || 'INCOMING';
      const dedupFingerprint = sha256Hex(
        `${provider.code}|${direction}|${externalTxId}|${amountMinor}|${senderNumber || ''}`
      );

      return {
        matched: true,
        providerId: provider.id,
        providerCode: provider.code,
        txType: rule.txType,
        txDirection: direction,
        amountMinor,
        currency: provider.currency,
        senderNumber,
        rawSenderNumber: rawSender ?? null,
        externalTxId,
        ruleName: rule.name,
        senderTrusted: senderMatched,
        dedupFingerprint,
      };
    }
  }

  // Explicitly detect outgoing/debit SMS so they are logged as OUTGOING and never allowed to settle invoices
  for (const outRule of OUTGOING_PATTERNS) {
    const match = body.match(outRule.pattern);
    if (!match) continue;
    const amountMinor = parseAmountToMinor(match[1]);
    const counterparty = normalizePhoneNumber(match[2]);
    const externalTxId = normalizeTxId(match[3]);
    const matchedProvider = scoredProviders.find((sp) => sp.score > 0)?.provider || null;

    if (amountMinor && externalTxId) {
      return {
        matched: true,
        providerId: matchedProvider?.id || null,
        providerCode: matchedProvider?.code || null,
        txType: outRule.txType,
        txDirection: 'OUTGOING',
        amountMinor,
        currency: matchedProvider?.currency || 'BDT',
        senderNumber: counterparty,
        rawSenderNumber: match[2],
        externalTxId,
        ruleName: outRule.name,
        senderTrusted: Boolean(matchedProvider),
        dedupFingerprint: sha256Hex(
          `${matchedProvider?.code || 'OUT'}|OUTGOING|${externalTxId}|${amountMinor}`
        ),
      };
    }
  }

  return {
    matched: false,
    providerId: null,
    providerCode: null,
    txType: null,
    txDirection: 'UNKNOWN',
    amountMinor: null,
    currency: 'BDT',
    senderNumber: null,
    rawSenderNumber: null,
    externalTxId: null,
    ruleName: null,
    senderTrusted: false,
    dedupFingerprint: sha256Hex(`UNPARSED|${normalizedSenderAddr}|${body.trim()}`),
  };
}
