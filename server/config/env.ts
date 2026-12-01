import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

const isProduction = process.env.NODE_ENV === 'production';

// Ephemeral dev-only fallback secrets so local/preview runs cleanly without hardcoded secrets.
// In production, explicit strong secrets MUST be provided via environment variables.
const ephemeralJwtSecret = crypto.randomBytes(32).toString('hex');
const ephemeralEncKey = crypto.randomBytes(32).toString('hex');

function resolveSecret(envName: string, fallback: string): string {
  const value = process.env[envName]?.trim();
  if (value && value.length >= 32) {
    return value;
  }
  if (isProduction && !process.env.ALLOW_EPHEMERAL_TEST_SECRETS) {
    throw new Error(`CRITICAL SECURITY ERROR: ${envName} must be set (min 32 chars) in production.`);
  }
  return value && value.length > 0 ? crypto.createHash('sha256').update(value).digest('hex') : fallback;
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction,
  port: Number(process.env.PORT || 3000),
  appUrl: process.env.APP_URL || 'http://localhost:3000',
  databaseClient: (process.env.DATABASE_CLIENT || 'sqlite').toLowerCase() as 'sqlite' | 'postgres',
  sqlitePath: process.env.SQLITE_PATH || './data/payledger.db',
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: resolveSecret('JWT_SECRET', ephemeralJwtSecret),
  encryptionMasterKey: resolveSecret('ENCRYPTION_MASTER_KEY', ephemeralEncKey),
  adminBootstrapPasscode: process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim() || '',
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  hmacTimestampWindowMs: 5 * 60 * 1000, // 5 minutes
  sessionTtlMs: 12 * 60 * 60 * 1000, // 12 hours
  pairingTokenTtlMs: 15 * 60 * 1000, // 15 minutes
  defaultInvoiceExpiryMs: 30 * 60 * 1000, // 30 minutes
};
