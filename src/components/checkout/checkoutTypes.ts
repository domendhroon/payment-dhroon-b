export type AccountType = 'PERSONAL' | 'MERCHANT' | 'AGENT' | 'BANK_ACCOUNT';
export type SubTab = 'PERSONAL' | 'MERCHANT' | 'AGENT';
export type CheckoutStep = 'selector' | 'account' | 'gateway' | 'verify' | 'receipt';

export interface CheckoutAccount {
  id: string;
  accountNumber: string;
  accountHolderName: string;
  accountType: AccountType;
}

export interface CheckoutPaymentOption {
  providerCode: string;
  providerName: string;
  providerType: string;
  accounts: CheckoutAccount[];
}

export interface PublicCheckoutInvoice {
  invoiceRef: string;
  businessRef: string;
  businessName: string;
  expectedAmountMinor: number;
  currency: string;
  paymentChannel: string;
  status: string;
  paymentStatus: string;
  lockedProviderCode: string | null;
  lockedProviderName: string | null;
  lockedReceivingAccountId: string | null;
  paidAt: string | null;
  expiresAt: string;
  createdAt: string;
  settledTxId: string | null;
}

export interface LastAttemptSummary {
  status: string;
  paymentStatus: string;
  submittedTxId: string | null;
  reviewReason: string | null;
  providerCode: string;
  providerName: string;
  accountType: string | null;
  createdAt: string;
}

export interface CheckoutPayload {
  invoice: PublicCheckoutInvoice;
  paymentOptions: CheckoutPaymentOption[];
  lastAttempt: LastAttemptSummary | null;
}

export interface SubmitCheckoutResponse extends CheckoutPayload {
  verificationOutcome: string;
  reason: string;
}

export interface ProviderTheme {
  code: string;
  name: string;
  subtitle: string;
  logo?: string;
  wideLogo?: string;
  bg: string;
  deep: string;
  ink: string;
  divider: string;
  accentStrip?: string;
  poly: [string, string, string, string];
  appLabel: string;
  trxPlaceholder: string;
  hasTabs: boolean;
}

export const PROVIDER_THEMES: Record<string, ProviderTheme> = {
  BKASH: {
    code: 'BKASH',
    name: 'bKash',
    subtitle: 'Pay with bKash Wallet',
    logo: '/assets/providers/bkash.png',
    wideLogo: '/assets/providers/bkash-wide.png',
    bg: '#D51065',
    deep: '#B80953',
    ink: '#B70056',
    divider: '#E84B70',
    poly: ['#C60B5B', '#DF116B', '#D10E62', '#B80953'],
    appLabel: 'বিকাশ অ্যাপে',
    trxPlaceholder: '8N7A6B5C4D',
    hasTabs: true,
  },
  NAGAD: {
    code: 'NAGAD',
    name: 'Nagad',
    subtitle: 'Pay with Nagad Account',
    logo: '/assets/providers/nagad.png',
    wideLogo: '/assets/providers/nagad.png',
    bg: '#B01216',
    deep: '#8E0B0E',
    ink: '#9E0E12',
    divider: '#C81D22',
    poly: ['#9E0E12', '#C81D22', '#A31014', '#8E0B0E'],
    appLabel: 'নগদ অ্যাপে',
    trxPlaceholder: '71N9A8B2C3',
    hasTabs: true,
  },
  ROCKET: {
    code: 'ROCKET',
    name: 'Rocket',
    subtitle: 'Dutch-Bangla Mobile Banking',
    logo: '/assets/providers/rocket.png',
    wideLogo: '/assets/providers/rocket.png',
    bg: '#8C3494',
    deep: '#6E2475',
    ink: '#6E2475',
    divider: '#8C3494',
    poly: ['#6E2475', '#8C3494', '#A243AA', '#531959'],
    appLabel: 'রকেট অ্যাপে',
    trxPlaceholder: 'RK82910455',
    hasTabs: true,
  },
  UPAY: {
    code: 'UPAY',
    name: 'Upay',
    subtitle: 'UCB Fintech Mobile Wallet',
    logo: '/assets/providers/upay.png',
    wideLogo: '/assets/providers/upay.png',
    bg: '#183F85',
    deep: '#143673',
    ink: '#143673',
    divider: '#FFD100',
    accentStrip: '#FFD100',
    poly: ['#143673', '#1D4B9A', '#183F85', '#0F2959'],
    appLabel: 'উপায় অ্যাপে',
    trxPlaceholder: '6U4P8A2Y9K',
    hasTabs: true,
  },
  BANK_TRANSFER: {
    code: 'BANK_TRANSFER',
    name: 'Bank Transfer',
    subtitle: 'NPSB, BEFTN & Local Bank',
    bg: '#0F4C5C',
    deep: '#0B3945',
    ink: '#0B3945',
    divider: '#0F4C5C',
    poly: ['#0B3945', '#0F4C5C', '#135D70', '#082A33'],
    appLabel: 'ব্যাংক অ্যাপ / ইন্টারনেট ব্যাংকিংয়ে',
    trxPlaceholder: 'NPSB98451203',
    hasTabs: false,
  },
};

export const ORDERED_PROVIDER_CODES = ['BKASH', 'NAGAD', 'ROCKET', 'UPAY', 'BANK_TRANSFER'];

export const SUB_TAB_META: Record<SubTab, { label: string; numberTitle: string }> = {
  PERSONAL: { label: 'Personal', numberTitle: 'PERSONAL NUMBER (SEND MONEY)' },
  MERCHANT: { label: 'Payment', numberTitle: 'MERCHANT NUMBER (PAYMENT)' },
  AGENT: { label: 'Cash Out', numberTitle: 'AGENT NUMBER (CASH OUT)' },
};

export function sanitizeReturnUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function formatReceiptTime(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return 'Just now';
  return `${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}
