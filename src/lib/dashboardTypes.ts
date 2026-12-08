export type NavTab =
  | 'overview'
  | 'verifications'
  | 'invoices'
  | 'transactions'
  | 'tenants'
  | 'devices'
  | 'security'
  | 'demo';

export interface DashboardStats {
  invoices: {
    total_invoices: number;
    paid_invoices: number;
    manual_pending_invoices: number;
    awaiting_invoices: number;
    paid_volume_minor: number;
  };
  transactions: {
    total_transactions: number;
    auto_verified_count: number;
    manual_verified_count: number;
    flagged_count: number;
  };
  devices: {
    total_devices: number;
    active_devices: number;
    pending_devices: number;
    revoked_devices: number;
  };
  alerts: {
    open_alerts: number;
  };
}

export interface FeedbackMessage {
  type: 'ok' | 'err';
  text: string;
}

export function parseCheckoutRoute(): {
  invoiceRef: string | null;
  returnUrl: string | null;
  isDemo: boolean;
} {
  if (typeof window === 'undefined') {
    return { invoiceRef: null, returnUrl: null, isDemo: false };
  }
  const params = new URLSearchParams(window.location.search);
  const returnUrl = params.get('returnUrl');
  const queryPay = params.get('pay')?.trim();
  const pathMatch = window.location.pathname.match(/^\/pay\/([^/]+)\/?$/i);
  if (pathMatch && pathMatch[1]) {
    return { invoiceRef: decodeURIComponent(pathMatch[1]), returnUrl, isDemo: false };
  }
  if (queryPay) {
    return { invoiceRef: queryPay, returnUrl, isDemo: false };
  }
  const isDemoPath = /^\/demo\/?$/i.test(window.location.pathname) || params.has('demo');
  return { invoiceRef: null, returnUrl, isDemo: isDemoPath };
}

export const STATUS_LABELS: Record<string, string> = {
  PAID: 'Paid',
  SUCCESSFUL: 'Paid',
  AUTO_VERIFIED: 'Auto-Matched',
  MANUAL_VERIFIED: 'Confirmed',
  ONLINE: 'Online',
  SYNCED: 'Synced',
  ACTIVE: 'Active',
  DELIVERED: 'Delivered',
  RESOLVED: 'Resolved',
  VERIFIED: 'Verified',
  PARSED: 'Parsed',
  INCOMING: 'Received',
  OUTGOING: 'Sent Out',
  MANUAL_VERIFICATION_PENDING: 'Needs Review',
  REVIEW_REQUIRED: 'Needs Review',
  PENDING_VERIFICATION: 'Waiting for Payment',
  AUTO_VERIFICATION_PENDING: 'Checking SMS',
  PENDING_APPROVAL: 'Needs Approval',
  UNPAID: 'Unpaid',
  UNVERIFIED: 'Pending Check',
  UNPARSED: 'Unrecognized SMS',
  OVERPAID: 'Overpaid',
  OPEN: 'Open',
  MEDIUM: 'Medium',
  LOW: 'Low',
  REJECTED: 'Rejected',
  DUPLICATE: 'Duplicate',
  OFFLINE: 'Offline',
  FAILED: 'Failed',
  DEAD_LETTER: 'Failed',
  REVOKED: 'Disabled',
  DISABLED: 'Disabled',
  EXPIRED: 'Expired',
  CRITICAL: 'Critical',
  HIGH: 'High Risk',
  MFS_TRANSFER: 'Mobile Money',
  BANK_TRANSFER: 'Bank Transfer',
  COD: 'Cash on Delivery',
};

export function humanizeStatus(status: string): string {
  if (STATUS_LABELS[status]) return STATUS_LABELS[status];
  return status
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

export function formatShortTime(value: unknown): string {
  if (!value) return '-';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
