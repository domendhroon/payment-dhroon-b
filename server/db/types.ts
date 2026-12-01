export type InvoiceStatus =
  | 'UNPAID'
  | 'VERIFICATION_PENDING'
  | 'AUTO_VERIFICATION_PENDING'
  | 'MANUAL_VERIFICATION_PENDING'
  | 'PAID'
  | 'FAILED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'OVERPAID'
  | 'REVERSED';

export type PaymentStatus =
  | 'PENDING_VERIFICATION'
  | 'REVIEW_REQUIRED'
  | 'SUCCESSFUL'
  | 'REJECTED'
  | 'DUPLICATE';

export type SmsSyncStatus =
  | 'SYNCED'
  | 'DUPLICATE'
  | 'UNPARSED'
  | 'FAILED';

export type PaymentChannel = 'MFS_TRANSFER' | 'BANK_TRANSFER' | 'COD';

export type DeviceStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

export type TxDirection = 'INCOMING' | 'OUTGOING' | 'UNKNOWN';

export type TxStatus =
  | 'RECEIVED'
  | 'MATCHED'
  | 'VERIFIED'
  | 'MANUAL_REVIEW'
  | 'REJECTED'
  | 'REVERSED'
  | 'DUPLICATE_BLOCKED';

export type VerificationStatus =
  | 'UNMATCHED'
  | 'AUTO_VERIFIED'
  | 'MANUAL_VERIFIED'
  | 'FLAGGED'
  | 'REJECTED';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  mfaEnabled: boolean;
  status: string;
  roles: Array<{ roleName: string; businessId: string | null }>;
  permissions: string[];
  isSuperAdmin: boolean;
  businessIds: string[];
}
