import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';

export type DbInstance = Database.Database;

let dbInstance: DbInstance | null = null;

export function createDatabase(sqlitePath = env.sqlitePath): DbInstance {
  if (sqlitePath !== ':memory:') {
    const dir = path.dirname(path.resolve(sqlitePath));
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new Database(sqlitePath);
  db.pragma('foreign_keys = ON');
  if (sqlitePath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('busy_timeout = 5000');
  runMigrations(db);
  seedSystemCatalog(db);
  return db;
}

export function getDb(): DbInstance {
  if (!dbInstance) {
    dbInstance = createDatabase();
  }
  return dbInstance;
}

export function setDbForTesting(db: DbInstance): void {
  dbInstance = db;
}

export function runMigrations(db: DbInstance): void {
  const migrationsDir = path.resolve(process.cwd(), 'server/db/migrations');
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const checkStmt = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?');
  const markStmt = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');

  for (const file of files) {
    const applied = checkStmt.get(file);
    if (!applied) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      const apply = db.transaction(() => {
        db.exec(sql);
        markStmt.run(file);
      });
      apply();
    }
  }
}

export function withImmediateTransaction<T>(db: DbInstance, fn: () => T): T {
  const tx = db.transaction(fn);
  return tx.immediate();
}

function seedSystemCatalog(db: DbInstance): void {
  const insertRole = db.prepare(
    `INSERT OR IGNORE INTO roles (id, name, description, is_system) VALUES (?, ?, ?, 1)`
  );
  const insertPerm = db.prepare(
    `INSERT OR IGNORE INTO permissions (id, code, description) VALUES (?, ?, ?)`
  );
  const insertRolePerm = db.prepare(
    `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`
  );

  const roles = [
    ['role_super_admin', 'SUPER_ADMIN', 'Platform-wide administrator across all tenants and system settings'],
    ['role_business_admin', 'BUSINESS_ADMIN', 'Full operational administrator scoped to assigned businesses'],
    ['role_finance_reviewer', 'FINANCE_REVIEWER', 'Authorized to investigate and manually confirm/reject pending payments'],
    ['role_operator', 'OPERATOR', 'Manage devices, accounts, and view invoices/transactions for assigned businesses'],
    ['role_auditor', 'AUDITOR', 'Read-only access to audit logs, reports, and reconciliation ledgers'],
  ];

  const permissions = [
    ['perm_dashboard_read', 'dashboard:read', 'View dashboard analytics and statistics'],
    ['perm_business_manage', 'business:manage', 'Create and manage businesses/tenants'],
    ['perm_user_manage', 'user:manage', 'Manage users and RBAC role assignments'],
    ['perm_provider_manage', 'provider:manage', 'Configure payment providers and SMS parsing rules'],
    ['perm_account_manage', 'account:manage', 'Manage receiving accounts and reconciliations'],
    ['perm_device_manage', 'device:manage', 'Issue pairing tokens, approve, suspend, and revoke Android devices'],
    ['perm_invoice_read', 'invoice:read', 'View invoices and status history'],
    ['perm_invoice_write', 'invoice:write', 'Create, cancel, and manage invoices'],
    ['perm_tx_read', 'transaction:read', 'View transactions and investigation history'],
    ['perm_tx_adjust', 'transaction:adjust', 'Perform safe transaction adjustments and reversals'],
    ['perm_manual_verify', 'verification:manual_approve', 'Confirm or reject manual verification payments and COD'],
    ['perm_integration_manage', 'integration:manage', 'Manage external API integrations and webhook secrets'],
    ['perm_security_manage', 'security:manage', 'View and resolve security alerts'],
    ['perm_audit_read', 'audit:read', 'View immutable financial and security audit logs'],
    ['perm_report_read', 'report:read', 'View and export reconciliation reports'],
  ];

  const rolePermMap: Record<string, string[]> = {
    role_super_admin: permissions.map((p) => p[0]),
    role_business_admin: [
      'perm_dashboard_read',
      'perm_user_manage',
      'perm_account_manage',
      'perm_device_manage',
      'perm_invoice_read',
      'perm_invoice_write',
      'perm_tx_read',
      'perm_tx_adjust',
      'perm_manual_verify',
      'perm_integration_manage',
      'perm_security_manage',
      'perm_audit_read',
      'perm_report_read',
    ],
    role_finance_reviewer: [
      'perm_dashboard_read',
      'perm_invoice_read',
      'perm_tx_read',
      'perm_manual_verify',
      'perm_report_read',
      'perm_audit_read',
    ],
    role_operator: [
      'perm_dashboard_read',
      'perm_account_manage',
      'perm_device_manage',
      'perm_invoice_read',
      'perm_invoice_write',
      'perm_tx_read',
    ],
    role_auditor: [
      'perm_dashboard_read',
      'perm_invoice_read',
      'perm_tx_read',
      'perm_audit_read',
      'perm_report_read',
      'perm_security_manage',
    ],
  };

  const insertProvider = db.prepare(`
    INSERT OR IGNORE INTO payment_providers (
      id, code, name, provider_type, sms_senders_json, parsing_rules_json,
      txid_regex, supported_tx_types_json, currency, verification_capabilities_json, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);

  const defaultProviders = [
    {
      id: 'prov_bkash',
      code: 'BKASH',
      name: 'bKash',
      providerType: 'MFS',
      smsSenders: ['bKash', '16247'],
      parsingRules: [
        {
          name: 'bkash_received_money',
          txType: 'SEND_MONEY_RECEIVED',
          pattern:
            'You have received (?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*from\\s*(01\\d{9}|\\+?8801\\d{9}).*?TrxID[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
        {
          name: 'bkash_cash_in',
          txType: 'CASH_IN',
          pattern:
            'Cash In (?:of\\s*)?(?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*from\\s*(01\\d{9}|\\+?8801\\d{9}|[A-Za-z0-9]+).*?TrxID[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
        {
          name: 'bkash_payment_received',
          txType: 'PAYMENT_RECEIVED',
          pattern:
            'You have received payment (?:of\\s*)?(?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*from\\s*(01\\d{9}|\\+?8801\\d{9}).*?TrxID[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
        {
          name: 'bkash_payment_alt',
          txType: 'PAYMENT_RECEIVED',
          pattern:
            'Payment (?:of\\s*)?(?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*(?:received\\s*)?from\\s*(01\\d{9}|\\+?8801\\d{9}).*?TrxID[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
      ],
      txidRegex: '^[A-Z0-9]{6,20}$',
      supportedTxTypes: ['SEND_MONEY_RECEIVED', 'CASH_IN', 'PAYMENT_RECEIVED'],
      currency: 'BDT',
      verificationCapabilities: { sms_evidence: true, official_api: false },
    },
    {
      id: 'prov_nagad',
      code: 'NAGAD',
      name: 'Nagad',
      providerType: 'MFS',
      smsSenders: ['NAGAD', 'Nagad', '16167'],
      parsingRules: [
        {
          name: 'nagad_money_received',
          txType: 'SEND_MONEY_RECEIVED',
          pattern:
            '(?:Money|Payment|Send Money)\\s*Received\\.?\\s*Amount:\\s*(?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*(?:Sender|Customer|From):\\s*(01\\d{9}|\\+?8801\\d{9}).*?(?:TxnID|TrxID)[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
        {
          name: 'nagad_cash_in',
          txType: 'CASH_IN',
          pattern:
            'Cash In Received\\.?\\s*Amount:\\s*(?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*(?:Uddokta|Sender|Agent|From):\\s*(01\\d{9}|\\+?8801\\d{9}).*?(?:TxnID|TrxID)[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
        {
          name: 'nagad_received_tk',
          txType: 'SEND_MONEY_RECEIVED',
          pattern:
            'You have received (?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*from\\s*(01\\d{9}|\\+?8801\\d{9}).*?(?:TxnID|TrxID)[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
      ],
      txidRegex: '^[A-Z0-9]{6,20}$',
      supportedTxTypes: ['SEND_MONEY_RECEIVED', 'CASH_IN', 'PAYMENT_RECEIVED'],
      currency: 'BDT',
      verificationCapabilities: { sms_evidence: true, official_api: false },
    },
    {
      id: 'prov_rocket',
      code: 'ROCKET',
      name: 'Rocket (DBBL)',
      providerType: 'MFS',
      smsSenders: ['16216', 'Rocket', 'DBBL'],
      parsingRules: [
        {
          name: 'rocket_receive',
          txType: 'SEND_MONEY_RECEIVED',
          pattern:
            '(?:Cash-In|Send Money|Received)\\s*(?:of)?\\s*(?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*from\\s*(?:A/C[:\\s]*)?(01\\d{9,10}|\\+?8801\\d{9,10}).*?(?:TxnId|TrxID)[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
        {
          name: 'rocket_received_from',
          txType: 'SEND_MONEY_RECEIVED',
          pattern:
            '(?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*(?:has been\\s*)?received\\s*from\\s*(?:A/C[:\\s]*)?(01\\d{9,10}|\\+?8801\\d{9,10}).*?(?:TxnId|TrxID)[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
      ],
      txidRegex: '^[A-Z0-9]{6,20}$',
      supportedTxTypes: ['SEND_MONEY_RECEIVED', 'CASH_IN'],
      currency: 'BDT',
      verificationCapabilities: { sms_evidence: true, official_api: false },
    },
    {
      id: 'prov_upay',
      code: 'UPAY',
      name: 'Upay',
      providerType: 'MFS',
      smsSenders: ['UPAY', 'Upay', '16268'],
      parsingRules: [
        {
          name: 'upay_received',
          txType: 'SEND_MONEY_RECEIVED',
          pattern:
            'You have received (?:Tk\\.?|BDT)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*from\\s*(01\\d{9}|\\+?8801\\d{9}).*?(?:TrxID|TxnID)[:\\s]*([A-Z0-9]{6,20})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
      ],
      txidRegex: '^[A-Z0-9]{6,20}$',
      supportedTxTypes: ['SEND_MONEY_RECEIVED', 'CASH_IN', 'PAYMENT_RECEIVED'],
      currency: 'BDT',
      verificationCapabilities: { sms_evidence: true, official_api: false },
    },
    {
      id: 'prov_bank_transfer',
      code: 'BANK_TRANSFER',
      name: 'Bank Transfer (NPSB / BEFTN / RTGS)',
      providerType: 'BANK',
      smsSenders: ['DBBL', 'CITYBANK', 'BRACBANK', 'EBL', 'IBBL', 'BANK'],
      parsingRules: [
        {
          name: 'bank_credit_generic',
          txType: 'BANK_CREDIT',
          pattern:
            '(?:Credited|Received)\\s*(?:BDT|Tk\\.?)\\s*([0-9,]+(?:\\.[0-9]{1,2})?).*?(?:From|A/C)\\s*([A-Z0-9*\\-]{4,24}).*?(?:Ref|TxnID|TrxID)[:\\s]*([A-Z0-9\\-]{6,24})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
      ],
      txidRegex: '^[A-Z0-9\\-]{6,32}$',
      supportedTxTypes: ['BANK_CREDIT'],
      currency: 'BDT',
      verificationCapabilities: { sms_evidence: true, official_api: false },
    },
    {
      id: 'prov_bangla_qr',
      code: 'BANGLA_QR',
      name: 'Bangla QR',
      providerType: 'QR',
      smsSenders: ['BanglaQR', 'BANGLAQR'],
      parsingRules: [
        {
          name: 'bangla_qr_payment',
          txType: 'QR_PAYMENT',
          pattern:
            'QR Payment\\s*(?:BDT|Tk\\.?)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s*from\\s*([A-Za-z0-9+\\-]{4,20}).*?(?:Ref|TrxID|TxnID)[:\\s]*([A-Z0-9]{6,24})',
          groups: { amount: 1, sender: 2, txId: 3 },
        },
      ],
      txidRegex: '^[A-Z0-9]{6,24}$',
      supportedTxTypes: ['QR_PAYMENT'],
      currency: 'BDT',
      verificationCapabilities: { sms_evidence: true, official_api: false },
    },
  ];

  const syncDefaultProviderRules = db.prepare(`
    UPDATE payment_providers
    SET parsing_rules_json = ?, txid_regex = ?
    WHERE id = ? AND updated_at = created_at
  `);

  const tx = db.transaction(() => {
    for (const [id, name, description] of roles) {
      insertRole.run(id, name, description);
    }
    for (const [id, code, description] of permissions) {
      insertPerm.run(id, code, description);
    }
    for (const [roleId, permIds] of Object.entries(rolePermMap)) {
      for (const permId of permIds) {
        insertRolePerm.run(roleId, permId);
      }
    }
    for (const p of defaultProviders) {
      const rulesJson = JSON.stringify(p.parsingRules);
      insertProvider.run(
        p.id,
        p.code,
        p.name,
        p.providerType,
        JSON.stringify(p.smsSenders),
        rulesJson,
        p.txidRegex,
        JSON.stringify(p.supportedTxTypes),
        p.currency,
        JSON.stringify(p.verificationCapabilities)
      );
      syncDefaultProviderRules.run(rulesJson, p.txidRegex, p.id);
    }
  });
  tx();
}
