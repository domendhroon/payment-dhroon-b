import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Info,
  Landmark,
  Loader2,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
  XCircle,
} from 'lucide-react';
import { apiFetch, formatMinor } from '../lib/api';

type AccountType = 'PERSONAL' | 'MERCHANT' | 'AGENT' | 'BANK_ACCOUNT';
type SubTab = 'PERSONAL' | 'MERCHANT' | 'AGENT';
type CheckoutStep = 'selector' | 'account' | 'gateway' | 'verify' | 'receipt';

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

interface SubmitCheckoutResponse extends CheckoutPayload {
  verificationOutcome: string;
  reason: string;
}

interface ProviderTheme {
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

const PROVIDER_THEMES: Record<string, ProviderTheme> = {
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

const ORDERED_PROVIDER_CODES = ['BKASH', 'NAGAD', 'ROCKET', 'UPAY', 'BANK_TRANSFER'];

const SUB_TAB_META: Record<SubTab, { label: string; numberTitle: string }> = {
  PERSONAL: { label: 'Personal', numberTitle: 'PERSONAL NUMBER (SEND MONEY)' },
  MERCHANT: { label: 'Payment', numberTitle: 'MERCHANT NUMBER (PAYMENT)' },
  AGENT: { label: 'Cash Out', numberTitle: 'AGENT NUMBER (CASH OUT)' },
};

function sanitizeReturnUrl(raw?: string | null): string | null {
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

function formatReceiptTime(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return 'Just now';
  return `${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

interface HostedCheckoutPageProps {
  invoiceRef: string;
  returnUrl?: string | null;
  onExit?: () => void;
  embedded?: boolean;
  demoPayload?: CheckoutPayload | null;
  demoUsedTxIds?: string[];
  onDemoComplete?: (payload: CheckoutPayload) => void;
}

export function HostedCheckoutPage({
  invoiceRef,
  returnUrl,
  onExit,
  embedded = false,
  demoPayload = null,
  demoUsedTxIds = [],
  onDemoComplete,
}: HostedCheckoutPageProps) {
  const safeReturnUrl = useMemo(() => sanitizeReturnUrl(returnUrl), [returnUrl]);

  const [loading, setLoading] = useState(!demoPayload);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [data, setData] = useState<CheckoutPayload | null>(demoPayload);

  const [step, setStep] = useState<CheckoutStep>('selector');
  const [selectedMethod, setSelectedMethod] = useState<string>('BKASH');
  const [selectedSubTab, setSelectedSubTab] = useState<SubTab>('PERSONAL');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [cancelledMessage, setCancelledMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [senderNumber, setSenderNumber] = useState('');
  const [accountError, setAccountError] = useState<string | null>(null);
  const [showTerms, setShowTerms] = useState(false);
  const [trxId, setTrxId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitOutcomeReason, setSubmitOutcomeReason] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const accountInputRef = useRef<HTMLInputElement | null>(null);

  const optionByCode = useMemo(() => {
    const map = new Map<string, CheckoutPaymentOption>();
    for (const opt of data?.paymentOptions || []) {
      map.set(opt.providerCode, opt);
    }
    return map;
  }, [data]);

  const orderedCards = useMemo(() => {
    const extras = (data?.paymentOptions || [])
      .map((o) => o.providerCode)
      .filter((code) => !ORDERED_PROVIDER_CODES.includes(code));
    return [...ORDERED_PROVIDER_CODES, ...extras];
  }, [data]);

  useEffect(() => {
    setStep('selector');
    setSelectedAccountId('');
    setSenderNumber('');
    setAccountError(null);
    setShowTerms(false);
    setTrxId('');
    setSubmitError(null);
    setSubmitOutcomeReason(null);
    setCancelledMessage(null);
    setPolling(false);
  }, [invoiceRef]);

  const loadCheckout = useCallback(
    async (silent = false) => {
      if (demoPayload) {
        setData(demoPayload);
        setLoading(false);
        setLoadError(null);
        if (demoPayload.paymentOptions.length > 0) {
          setSelectedMethod((prev) => {
            if (demoPayload.invoice.lockedProviderCode) return demoPayload.invoice.lockedProviderCode;
            if (demoPayload.paymentOptions.some((o) => o.providerCode === prev)) return prev;
            return demoPayload.paymentOptions[0].providerCode;
          });
        }
        return;
      }

      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const res = await apiFetch<CheckoutPayload>(
          `/api/v1/checkout/${encodeURIComponent(invoiceRef)}`
        );
        setData(res);

        // Determine initial provider selection cleanly
        if (res.paymentOptions.length > 0) {
          setSelectedMethod((prev) => {
            if (res.invoice.lockedProviderCode) return res.invoice.lockedProviderCode;
            if (res.paymentOptions.some((o) => o.providerCode === prev)) return prev;
            return res.paymentOptions[0].providerCode;
          });
        } else if (res.invoice.lockedProviderCode) {
          setSelectedMethod(res.invoice.lockedProviderCode);
        }

        // Jump straight to receipt for already settled/pending-review/terminal states
        if (res.invoice.status === 'PAID') {
          if (res.lastAttempt?.providerCode) {
            setSelectedMethod(res.lastAttempt.providerCode);
          }
          setStep('receipt');
          setPolling(false);
        } else if (
          res.invoice.status === 'MANUAL_VERIFICATION_PENDING' ||
          res.invoice.status === 'OVERPAID'
        ) {
          if (res.lastAttempt?.providerCode) {
            setSelectedMethod(res.lastAttempt.providerCode);
          }
          setStep('receipt');
          setPolling(false);
        } else if (res.invoice.status === 'AUTO_VERIFICATION_PENDING') {
          if (res.lastAttempt?.providerCode) {
            setSelectedMethod(res.lastAttempt.providerCode);
          }
          if (!silent) {
            setStep('receipt');
          }
          setPolling(true);
        } else if (['EXPIRED', 'REJECTED', 'REVERSED', 'FAILED'].includes(res.invoice.status)) {
          if (res.lastAttempt?.providerCode) {
            setSelectedMethod(res.lastAttempt.providerCode);
          }
          setStep('receipt');
          setPolling(false);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Unable to load payment page.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [invoiceRef, demoPayload]
  );

  useEffect(() => {
    loadCheckout(false);
  }, [loadCheckout]);

  // Live polling while waiting for Android SMS auto-verification
  useEffect(() => {
    if (!polling || !data) return;
    if (data.invoice.status !== 'AUTO_VERIFICATION_PENDING') {
      setPolling(false);
      return;
    }
    const timer = setInterval(() => {
      loadCheckout(true);
    }, 4000);
    return () => clearInterval(timer);
  }, [polling, data, loadCheckout]);

  // Sync default sub-tab and account when provider changes
  const activeOption = optionByCode.get(selectedMethod);
  const availableSubTabs = useMemo(() => {
    const accounts = activeOption?.accounts || [];
    return {
      PERSONAL: accounts.some((a) => a.accountType === 'PERSONAL'),
      MERCHANT: accounts.some((a) => a.accountType === 'MERCHANT'),
      AGENT: accounts.some((a) => a.accountType === 'AGENT'),
    };
  }, [activeOption]);

  useEffect(() => {
    const accounts = activeOption?.accounts || [];
    if (accounts.length === 0) {
      setSelectedAccountId('');
      return;
    }
    const theme = PROVIDER_THEMES[selectedMethod];
    if (theme && !theme.hasTabs) {
      setSelectedAccountId(accounts[0].id);
      return;
    }
    if (!availableSubTabs[selectedSubTab]) {
      const firstSub = (['PERSONAL', 'MERCHANT', 'AGENT'] as SubTab[]).find(
        (sub) => availableSubTabs[sub]
      );
      if (firstSub) {
        setSelectedSubTab(firstSub);
        const match = accounts.find((a) => a.accountType === firstSub);
        setSelectedAccountId(match?.id || accounts[0].id);
        return;
      }
    }
    const matchingAccounts = accounts.filter((a) => a.accountType === selectedSubTab);
    if (matchingAccounts.length > 0 && !matchingAccounts.some((a) => a.id === selectedAccountId)) {
      setSelectedAccountId(matchingAccounts[0].id);
    } else if (matchingAccounts.length === 0) {
      setSelectedAccountId(accounts[0].id);
    }
  }, [activeOption, selectedMethod, selectedSubTab, availableSubTabs, selectedAccountId]);

  const activeAccount = useMemo(() => {
    const accounts = activeOption?.accounts || [];
    const theme = PROVIDER_THEMES[selectedMethod];
    const pool =
      theme && !theme.hasTabs
        ? accounts
        : accounts.filter((a) => a.accountType === selectedSubTab);
    const effective = pool.length > 0 ? pool : accounts;
    return effective.find((a) => a.id === selectedAccountId) || effective[0] || null;
  }, [activeOption, selectedAccountId, selectedMethod, selectedSubTab]);

  const currentTheme: ProviderTheme = useMemo(() => {
    if (PROVIDER_THEMES[selectedMethod]) return PROVIDER_THEMES[selectedMethod];
    const opt = optionByCode.get(selectedMethod);
    return {
      code: selectedMethod,
      name: opt?.providerName || selectedMethod,
      subtitle: 'Pay with Mobile Wallet',
      bg: '#0F4C5C',
      deep: '#0B3945',
      ink: '#0B3945',
      divider: '#0F4C5C',
      poly: ['#0B3945', '#0F4C5C', '#135D70', '#082A33'],
      appLabel: 'পেমেন্ট অ্যাপে',
      trxPlaceholder: 'TX12345678',
      hasTabs: opt?.providerType === 'MFS',
    };
  }, [selectedMethod, optionByCode]);

  const formattedAmount = data
    ? formatMinor(data.invoice.expectedAmountMinor, data.invoice.currency)
    : '৳0';

  const isBankMethod = selectedMethod === 'BANK_TRANSFER' || !currentTheme.hasTabs;
  const isSenderNumberValid = useMemo(() => {
    const trimmed = senderNumber.trim();
    if (isBankMethod) {
      return trimmed.length >= 6;
    }
    return /^01\d{9}$/.test(trimmed);
  }, [senderNumber, isBankMethod]);

  const isTrxIdValid = useMemo(() => trxId.trim().length >= 6, [trxId]);

  function handleContinueFromSelector() {
    setCancelledMessage(null);
    if (!activeOption || activeOption.accounts.length === 0) {
      setCancelledMessage(
        'এই পেমেন্ট মেথডে এই মুহূর্তে কোনো অনলাইন রিসিভিং নম্বর চালু নেই। অনুগ্রহ করে অন্য একটি মেথড বেছে নিন।'
      );
      return;
    }
    setAccountError(null);
    setShowTerms(false);
    setSubmitError(null);
    setStep('account');
  }

  function handleConfirmAccount() {
    const trimmed = senderNumber.trim();
    if (isBankMethod) {
      if (trimmed.length < 6) {
        setAccountError('অনুগ্রহ করে আপনার সঠিক ব্যাংক অ্যাকাউন্ট বা মোবাইল নম্বর দিন (কমপক্ষে ৬ অক্ষর)।');
        accountInputRef.current?.focus();
        return;
      }
    } else if (!/^01\d{9}$/.test(trimmed)) {
      setAccountError(`অনুগ্রহ করে সঠিক ১১ ডিজিটের ${currentTheme.name} নম্বর দিন (01XXXXXXXXX)।`);
      accountInputRef.current?.focus();
      return;
    }
    setAccountError(null);
    setShowTerms(false);
    setSubmitError(null);
    setStep('gateway');
  }

  function handleCopyNumber() {
    if (!activeAccount?.accountNumber) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(activeAccount.accountNumber).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }

  async function handleSubmitVerification(allowWithoutTrxId = false) {
    if (!data) return;
    setSubmitError(null);
    setSubmitOutcomeReason(null);

    const cleanedSender = senderNumber.trim();
    const cleanedTrx = allowWithoutTrxId ? '' : trxId.trim().toUpperCase();

    if (cleanedSender.replace(/[^0-9]/g, '').length < 6 && cleanedSender.length < 6) {
      setSubmitError('অনুগ্রহ করে যে নম্বর থেকে টাকা পাঠিয়েছেন সেটি লিখুন (কমপক্ষে ৬ ডিজিট)।');
      return;
    }
    if (!allowWithoutTrxId && !cleanedTrx) {
      setSubmitError('অনুগ্রহ করে সঠিক Transaction ID (TrxID) লিখুন।');
      return;
    }

    setSubmitting(true);
    try {
      if (demoPayload) {
        const normalizedDemoTx = cleanedTrx.replace(/\s+/g, '').toUpperCase();
        if (
          !allowWithoutTrxId &&
          normalizedDemoTx &&
          demoUsedTxIds.includes(normalizedDemoTx)
        ) {
          setSubmitError(
            'এই Transaction ID ইতিমধ্যেই অন্য একটি পেমেন্টে ব্যবহৃত হয়েছে। সঠিক TrxID দিন।'
          );
          return;
        }
        const nowIso = new Date().toISOString();
        const isManual = allowWithoutTrxId || !cleanedTrx;
        const nextPayload: CheckoutPayload = {
          invoice: {
            ...data.invoice,
            status: isManual ? 'MANUAL_VERIFICATION_PENDING' : 'PAID',
            paymentStatus: isManual ? 'REVIEW_REQUIRED' : 'SUCCESSFUL',
            paidAt: isManual ? null : nowIso,
            settledTxId: isManual ? null : normalizedDemoTx,
          },
          paymentOptions: data.paymentOptions,
          lastAttempt: {
            status: isManual ? 'MANUAL_VERIFICATION_PENDING' : 'MATCHED_AUTO',
            paymentStatus: isManual ? 'REVIEW_REQUIRED' : 'SUCCESSFUL',
            submittedTxId: cleanedTrx || null,
            reviewReason: isManual
              ? 'Demo preview: TrxID ছাড়া জমা দেওয়া হয়েছে, অ্যাডমিন রিভিউ মোড দেখানো হচ্ছে।'
              : null,
            providerCode: selectedMethod,
            providerName: currentTheme.name,
            accountType: activeAccount?.accountType || null,
            createdAt: nowIso,
          },
        };
        setData(nextPayload);
        setSubmitOutcomeReason(
          isManual
            ? 'Demo preview: TrxID না দেওয়ায় অ্যাডমিন রিভিউয়ের জন্য জমা হয়েছে।'
            : 'Demo preview: SMS ও TrxID সফলভাবে ম্যাচ হয়েছে।'
        );
        setPolling(false);
        setStep('receipt');
        if (onDemoComplete) {
          onDemoComplete(nextPayload);
        }
        return;
      }

      const res = await apiFetch<SubmitCheckoutResponse>(
        `/api/v1/checkout/${encodeURIComponent(data.invoice.invoiceRef)}/submit`,
        {
          method: 'POST',
          body: {
            providerCode: selectedMethod,
            receivingAccountId: activeAccount?.id,
            senderNumber: cleanedSender,
            submittedTxId: cleanedTrx || null,
          },
        }
      );

      setData({
        invoice: res.invoice,
        paymentOptions: res.paymentOptions,
        lastAttempt: res.lastAttempt,
      });
      setSubmitOutcomeReason(res.reason);

      if (res.verificationOutcome === 'REJECTED_REPLAY_TXID') {
        setSubmitError(
          'এই Transaction ID ইতিমধ্যেই অন্য একটি পেমেন্টে ব্যবহৃত হয়েছে। সঠিক TrxID দিন।'
        );
        return;
      }
      if (
        (res.verificationOutcome === 'REJECTED_AMOUNT_MISMATCH' ||
          res.verificationOutcome === 'FAILED') &&
        res.invoice.status !== 'MANUAL_VERIFICATION_PENDING' &&
        res.invoice.status !== 'OVERPAID'
      ) {
        setSubmitError(res.reason || 'পেমেন্ট যাচাই করা যায়নি। তথ্য পরীক্ষা করে আবার চেষ্টা করুন।');
        return;
      }

      if (
        res.invoice.status === 'PAID' ||
        res.invoice.status === 'MANUAL_VERIFICATION_PENDING' ||
        res.invoice.status === 'OVERPAID'
      ) {
        setPolling(false);
        setStep('receipt');
      } else if (res.invoice.status === 'AUTO_VERIFICATION_PENDING') {
        setPolling(true);
        setStep('receipt');
      } else {
        setPolling(false);
        setStep('receipt');
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to verify transaction.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleDone() {
    if (safeReturnUrl) {
      window.location.href = safeReturnUrl;
      return;
    }
    if (onExit) {
      onExit();
      return;
    }
    setStep('selector');
    loadCheckout(true);
  }

  const instructionsList = useMemo(() => {
    if (selectedMethod === 'BANK_TRANSFER' || !currentTheme.hasTabs) {
      return [
        'উপরের ব্যাংক অ্যাকাউন্ট নাম্বারটি কপি করুন।',
        'আপনার ব্যাংক অ্যাপ বা ইন্টারনেট ব্যাংকিংয়ে প্রবেশ করে Fund Transfer (NPSB / BEFTN) নির্বাচন করুন।',
        `অ্যাকাউন্ট নাম্বার পেস্ট করুন এবং ঠিক ${formattedAmount} ট্রান্সফার করুন।`,
        'সফল ট্রান্সফারের পর Reference / Transaction ID সংরক্ষণ করুন।',
      ];
    }
    if (selectedSubTab === 'MERCHANT') {
      return [
        'উপরের মার্চেন্ট নাম্বারটি কপি করুন।',
        `${currentTheme.appLabel} প্রবেশ করে Payment নির্বাচন করুন।`,
        `মার্চেন্ট নাম্বারটি পেস্ট করুন এবং ঠিক ${formattedAmount} পেমেন্ট করুন।`,
        'সফল লেনদেনের পর Transaction ID কপি করে সংরক্ষণ করুন।',
      ];
    }
    if (selectedSubTab === 'AGENT') {
      return [
        'উপরের এজেন্ট নাম্বারটি কপি করুন।',
        `${currentTheme.appLabel} প্রবেশ করে Cash Out নির্বাচন করুন।`,
        `এজেন্ট নাম্বারটি পেস্ট করুন এবং ঠিক ${formattedAmount} ক্যাশ আউট করুন।`,
        'সফল লেনদেনের পর Transaction ID কপি করে সংরক্ষণ করুন।',
      ];
    }
    return [
      'উপরের পার্সোনাল নাম্বারটি কপি করুন।',
      `${currentTheme.appLabel} প্রবেশ করে Send Money নির্বাচন করুন।`,
      `অ্যাকাউন্ট নাম্বারটি পেস্ট করুন এবং ঠিক ${formattedAmount} পাঠিয়ে দিন।`,
      'সফল লেনদেনের পর Transaction ID কপি করে সংরক্ষণ করুন।',
    ];
  }, [selectedMethod, selectedSubTab, currentTheme, formattedAmount]);

  if (loading) {
    return (
      <div
        className={
          embedded
            ? 'w-full py-12 flex items-center justify-center p-4'
            : 'min-h-screen bg-[#E9ECEF] flex items-center justify-center p-4'
        }
      >
        <div className="w-full max-w-sm bg-white border border-[#D9D9D9] shadow-2xl p-8 text-center space-y-3">
          <Loader2 className="w-7 h-7 animate-spin mx-auto text-[#E2136E]" />
          <p className="text-sm font-medium text-[#333333]">Loading secure payment checkout...</p>
          <p className="text-xs text-[#757575] font-mono tabular-nums">{invoiceRef}</p>
        </div>
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div
        className={
          embedded
            ? 'w-full py-12 flex items-center justify-center p-4'
            : 'min-h-screen bg-[#E9ECEF] flex items-center justify-center p-4'
        }
      >
        <div className="w-full max-w-sm bg-white border border-[#D9D9D9] shadow-2xl overflow-hidden">
          <div className="h-1.5 w-full bg-[#B01216]" />
          <div className="p-6 text-center space-y-4">
            <XCircle className="w-10 h-10 text-[#B01216] mx-auto" />
            <div>
              <h1 className="text-base font-semibold text-[#333333]">Payment Link Unavailable</h1>
              <p className="text-xs text-[#757575] mt-1">
                {loadError || 'This payment request could not be found.'}
              </p>
            </div>
            {(onExit || safeReturnUrl) && (
              <button
                type="button"
                onClick={handleDone}
                className="w-full py-2.5 px-4 bg-[#333333] text-white text-xs font-bold uppercase tracking-wider hover:bg-black transition-colors cursor-pointer"
              >
                Go Back
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const { invoice, paymentOptions, lastAttempt } = data;
  const subLabelText = currentTheme.hasTabs
    ? `${currentTheme.name} · ${SUB_TAB_META[selectedSubTab].label}`
    : currentTheme.name;
  const displayTrxId =
    invoice.settledTxId ||
    lastAttempt?.submittedTxId ||
    trxId.trim().toUpperCase() ||
    'Pending Manual Review';

  function renderProviderBrandHeader() {
    if (selectedMethod === 'BKASH') {
      return (
        <img
          src="/assets/providers/bkash-wide.png"
          alt="bKash Payment"
          className="w-64 sm:w-72 h-auto object-contain"
          referrerPolicy="no-referrer"
        />
      );
    }
    if (selectedMethod === 'NAGAD') {
      return (
        <div className="w-64 sm:w-72 border border-[#C81D22] rounded-md px-4 py-1.5 flex items-center justify-between gap-2">
          <span className="text-[20px] font-semibold text-[#333333]">
            <span className="text-[#C81D22]">N</span>agad
          </span>
          <img
            src="/assets/providers/nagad.png"
            alt="Nagad"
            className="w-9 h-9 object-contain"
            referrerPolicy="no-referrer"
          />
          <span className="text-[20px] font-medium text-[#C81D22]">Payment</span>
        </div>
      );
    }
    if (selectedMethod === 'ROCKET') {
      return (
        <div className="w-64 sm:w-72 border border-[#8C3494] rounded-md px-4 py-1.5 flex items-center justify-between gap-2">
          <span className="text-[20px] font-semibold text-[#8C3494]">Rocket</span>
          <img
            src="/assets/providers/rocket.png"
            alt="Rocket"
            className="w-9 h-9 object-contain"
            referrerPolicy="no-referrer"
          />
          <span className="text-[20px] font-medium text-[#8C3494]">Payment</span>
        </div>
      );
    }
    if (selectedMethod === 'UPAY') {
      return (
        <div className="w-64 sm:w-72 border border-[#1D4B9A] rounded-md px-4 py-1.5 flex items-center justify-between gap-2">
          <span className="text-[20px] font-semibold text-[#1D4B9A]">Upay</span>
          <img
            src="/assets/providers/upay.png"
            alt="Upay"
            className="w-9 h-9 object-contain"
            referrerPolicy="no-referrer"
          />
          <span className="text-[20px] font-medium text-[#1D4B9A]">Payment</span>
        </div>
      );
    }
    return (
      <div
        className="w-64 sm:w-72 border rounded-md px-4 py-2 flex items-center justify-center gap-2"
        style={{ borderColor: currentTheme.ink }}
      >
        <Landmark className="w-5 h-5" style={{ color: currentTheme.ink }} />
        <span className="text-[18px] font-semibold" style={{ color: currentTheme.ink }}>
          {currentTheme.name}
        </span>
      </div>
    );
  }

  return (
    <div
      className={
        embedded
          ? 'w-full flex flex-col items-center justify-center'
          : 'min-h-screen w-full bg-[#E5E7EB] flex flex-col items-center justify-center p-3 sm:p-6'
      }
    >
      {onExit && !embedded && (
        <div className="w-full max-w-sm mb-3 flex items-center justify-between text-xs text-[#4A4A4A]">
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1.5 font-medium text-[#333333] hover:text-black cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to PayLedger Admin</span>
          </button>
          <span className="font-mono tabular-nums text-[#757575]">{invoice.invoiceRef}</span>
        </div>
      )}

      {/* STEP 1: CHOOSE PAYMENT METHOD */}
      {step === 'selector' && (
        <article
          className="w-full max-w-sm bg-white shadow-2xl overflow-hidden border border-[#D9D9D9]"
          aria-label="Select Payment Method"
        >
          <header className="bg-white px-4 py-4 border-b border-[#D9D9D9] flex items-center justify-between gap-3">
            <div className="flex flex-col min-w-0">
              <h1 className="text-[15px] font-semibold text-[#333333] leading-5">
                Choose Payment Method
              </h1>
              <p className="text-[13px] text-[#757575] truncate tabular-nums">
                {invoice.businessName} · Order: {invoice.businessRef}
              </p>
            </div>
            <div className="shrink-0">
              <span className="text-[22px] font-semibold text-[#333333] tabular-nums">
                {formattedAmount}
              </span>
            </div>
          </header>

          <div
            className="h-1 w-full"
            style={{ backgroundColor: currentTheme.bg || '#E84B70' }}
            aria-hidden="true"
          />

          <section
            className="p-4 flex flex-col gap-3 bg-[#F7F7F7]"
            aria-label="Available payment options"
          >
            {paymentOptions.length === 0 && (
              <div className="p-3.5 bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
                এই শপের কোনো ভেরিফায়েড রিসিভিং নম্বর এখনো যোগ করা হয়নি। PayLedger অ্যাডমিন থেকে{' '}
                <strong>Shops &amp; Numbers</strong>-এ গিয়ে bKash / Nagad / Bank নম্বর যোগ করে Verified করুন।
              </div>
            )}

            {orderedCards.map((code) => {
              const theme = PROVIDER_THEMES[code] || {
                code,
                name: optionByCode.get(code)?.providerName || code,
                subtitle: 'Mobile Wallet',
                bg: '#0F4C5C',
                deep: '#0B3945',
                ink: '#0B3945',
                poly: ['#0B3945', '#0F4C5C', '#135D70', '#082A33'] as [string, string, string, string],
                appLabel: 'অ্যাপে',
                trxPlaceholder: 'TX123456',
                hasTabs: true,
              };
              const option = optionByCode.get(code);
              const enabled = Boolean(option && option.accounts.length > 0);
              const isSelected = selectedMethod === code;

              return (
                <button
                  key={code}
                  type="button"
                  disabled={!enabled}
                  onClick={() => {
                    setSelectedMethod(code);
                    setCancelledMessage(null);
                  }}
                  aria-pressed={isSelected}
                  className={`w-full p-3 rounded-sm flex items-center justify-between gap-3 text-left transition-colors duration-150 ${
                    !enabled
                      ? 'bg-white/60 border border-[#E5E5E5] opacity-55 cursor-not-allowed'
                      : isSelected
                      ? 'bg-white border-2 cursor-pointer'
                      : 'bg-white border border-[#D9D9D9] hover:bg-[#FAFAFA] cursor-pointer'
                  }`}
                  style={isSelected && enabled ? { borderColor: theme.ink } : undefined}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 shrink-0 rounded-sm bg-white border border-[#D9D9D9] flex items-center justify-center p-1">
                      {theme.logo ? (
                        <img
                          src={theme.logo}
                          alt={theme.name}
                          className="w-full h-full object-contain"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <Landmark className="w-6 h-6 text-[#333333]" />
                      )}
                    </div>
                    <div className="flex flex-col min-w-0">
                      <span className="text-[15px] font-medium text-[#333333] leading-5">
                        {theme.name}
                      </span>
                      <span className="text-[12px] text-[#757575] truncate">
                        {enabled
                          ? theme.subtitle
                          : invoice.lockedProviderCode && invoice.lockedProviderCode !== code
                          ? `Locked to ${invoice.lockedProviderName || invoice.lockedProviderCode}`
                          : 'Not configured by merchant'}
                      </span>
                    </div>
                  </div>

                  <span
                    className={`w-5 h-5 rounded-full border-2 shrink-0 flex items-center justify-center ${
                      isSelected && enabled ? '' : 'border-[#BDBDBD]'
                    }`}
                    style={isSelected && enabled ? { borderColor: theme.ink } : undefined}
                    aria-hidden="true"
                  >
                    {isSelected && enabled && (
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{ backgroundColor: theme.ink }}
                      />
                    )}
                  </span>
                </button>
              );
            })}

            {cancelledMessage && (
              <p className="text-xs text-[#B70056] text-center font-medium pt-1" role="status">
                {cancelledMessage}
              </p>
            )}
          </section>

          <footer className="grid grid-cols-2 divide-x divide-[#D9D9D9] border-t border-[#D9D9D9]">
            <button
              type="button"
              onClick={() => {
                if (safeReturnUrl || onExit) {
                  handleDone();
                } else {
                  setCancelledMessage('পেমেন্ট নির্বাচন বাতিল করা হয়েছে। চাইলে আবার বেছে নিতে পারেন।');
                }
              }}
              className="w-full py-3.5 bg-[#D4D4D4] text-[#333333] text-[13px] font-bold uppercase tracking-wider hover:bg-[#C4C4C4] transition-colors cursor-pointer whitespace-nowrap"
            >
              CLOSE
            </button>
            <button
              type="button"
              onClick={handleContinueFromSelector}
              disabled={!activeOption || activeOption.accounts.length === 0}
              className="w-full py-3.5 text-white text-[13px] font-bold uppercase tracking-wider transition-opacity hover:opacity-95 disabled:opacity-45 cursor-pointer whitespace-nowrap"
              style={{ backgroundColor: currentTheme.ink }}
            >
              CONTINUE
            </button>
          </footer>
        </article>
      )}

      {/* STEP 2: CUSTOMER ACCOUNT NUMBER ENTRY (MATCHES SCREENSHOT) */}
      {step === 'account' && (
        <article
          className="w-full max-w-sm bg-white shadow-2xl overflow-hidden border border-[#D9D9D9]"
          aria-label={`${currentTheme.name} Account Entry`}
        >
          {/* Top Brand Header */}
          <header className="bg-white px-4 py-3 flex items-center justify-center">
            {renderProviderBrandHeader()}
          </header>

          {/* Signature Provider Divider Bar */}
          <div
            className="h-1.5 w-full"
            style={{ backgroundColor: currentTheme.divider }}
            aria-hidden="true"
          />

          {/* Merchant Summary Strip */}
          <section className="bg-white px-3.5 py-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-10 h-10 shrink-0 rounded-full border border-[#D9D9D9] bg-white flex items-center justify-center">
                <ShoppingCart
                  className="w-4 h-4"
                  style={{ color: selectedMethod === 'BKASH' ? '#A67C52' : currentTheme.ink }}
                />
              </div>
              <div className="flex flex-col min-w-0">
                <h1 className="text-[14px] font-normal text-[#333333] leading-5 truncate">
                  {invoice.businessName}
                </h1>
                <p className="text-[13px] text-[#757575] tabular-nums truncate">
                  Invoice: {invoice.businessRef}
                </p>
              </div>
            </div>
            <div className="shrink-0">
              <span className="text-[22px] font-semibold text-[#333333] tabular-nums">
                {formattedAmount}
              </span>
            </div>
          </section>

          {/* Faceted Low-Poly Geometric Account Entry Zone */}
          <section
            className="relative px-4 py-6 overflow-hidden"
            style={{ backgroundColor: currentTheme.bg }}
          >
            <svg
              viewBox="0 0 380 180"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full pointer-events-none"
              aria-hidden="true"
            >
              <rect width="380" height="180" fill={currentTheme.bg} />
              <polygon points="0,0 95,0 45,65" fill={currentTheme.poly[1]} />
              <polygon points="95,0 190,0 135,55" fill={currentTheme.bg} />
              <polygon points="190,0 285,0 245,70" fill={currentTheme.poly[1]} />
              <polygon points="285,0 380,0 340,60" fill={currentTheme.poly[0]} />
              <polygon points="0,0 45,65 0,120" fill={currentTheme.bg} />
              <polygon points="95,0 135,55 45,65" fill={currentTheme.poly[0]} />
              <polygon points="190,0 245,70 135,55" fill={currentTheme.poly[1]} />
              <polygon points="285,0 340,60 245,70" fill={currentTheme.bg} />
              <polygon points="380,0 380,95 340,60" fill={currentTheme.poly[1]} />
              <polygon points="45,65 135,55 90,130" fill={currentTheme.poly[2]} />
              <polygon points="135,55 245,70 195,125" fill={currentTheme.poly[0]} />
              <polygon points="245,70 340,60 295,135" fill={currentTheme.poly[1]} />
              <polygon points="0,120 45,65 90,130" fill={currentTheme.poly[0]} />
              <polygon points="135,55 195,125 90,130" fill={currentTheme.bg} />
              <polygon points="245,70 295,135 195,125" fill={currentTheme.poly[2]} />
              <polygon points="340,60 380,95 295,135" fill={currentTheme.bg} />
              <polygon points="0,120 90,130 50,180 0,180" fill={currentTheme.poly[3]} />
              <polygon points="90,130 195,125 140,180 50,180" fill={currentTheme.poly[1]} />
              <polygon points="195,125 295,135 245,180 140,180" fill={currentTheme.poly[0]} />
              <polygon points="295,135 380,95 380,180 245,180" fill={currentTheme.poly[3]} />
            </svg>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleConfirmAccount();
              }}
              className="relative z-10 flex flex-col items-center gap-3.5"
            >
              <label
                htmlFor="checkout-account-input"
                className="w-full flex flex-col items-center gap-3"
              >
                <span className="text-[14px] font-normal text-white text-center">
                  {isBankMethod
                    ? 'Your Bank Account / Mobile number'
                    : `Your ${currentTheme.name} Account number`}
                </span>
                <input
                  ref={accountInputRef}
                  id="checkout-account-input"
                  type={isBankMethod ? 'text' : 'tel'}
                  inputMode={isBankMethod ? 'text' : 'numeric'}
                  maxLength={isBankMethod ? 32 : 11}
                  autoComplete="tel-national"
                  value={senderNumber}
                  onChange={(e) => {
                    const nextVal = isBankMethod
                      ? e.target.value
                      : e.target.value.replace(/\D/g, '').slice(0, 11);
                    setSenderNumber(nextVal);
                    setAccountError(null);
                  }}
                  placeholder={isBankMethod ? 'e.g 01XXXXXXXXX or A/C' : 'e.g 01XXXXXXXXX'}
                  className="w-full bg-white text-[#333333] placeholder:text-[#8E8E8E] border border-[#D9D9D9] rounded-none px-3 py-2 text-[14px] text-center tabular-nums focus:outline-none focus:ring-2 focus:ring-white"
                />
              </label>

              <p className="text-[13px] text-white text-center leading-snug">
                By clicking on <strong className="font-bold">Confirm,</strong> you are agreeing to
                the{' '}
                <button
                  type="button"
                  onClick={() => setShowTerms((v) => !v)}
                  className="font-bold underline hover:opacity-90 cursor-pointer"
                >
                  terms &amp; conditions
                </button>
              </p>

              {showTerms && (
                <div className="w-full bg-black/25 border border-white/30 px-3 py-2 text-[11px] text-white/95 text-center leading-relaxed">
                  পেমেন্টটি সরাসরি শপের ভেরিফায়েড অ্যাকাউন্টে পাঠানো হবে এবং প্রেরক নম্বর ও TrxID দিয়ে
                  স্বয়ংক্রিয়ভাবে বা অ্যাডমিন রিভিউয়ের মাধ্যমে যাচাই করা হবে।
                </div>
              )}

              {accountError && (
                <p
                  className="w-full bg-black/30 border border-white/30 px-3 py-1.5 text-[12px] text-white text-center"
                  role="status"
                >
                  {accountError}
                </p>
              )}
            </form>
          </section>

          {/* Split Bottom Action Bar */}
          <footer className="grid grid-cols-2 divide-x divide-[#D9D9D9] border-t border-[#D9D9D9]">
            <button
              type="button"
              onClick={() => {
                setAccountError(null);
                setShowTerms(false);
                setStep('selector');
              }}
              className="w-full py-3.5 bg-[#D4D4D4] text-[#333333] text-[13px] font-bold uppercase tracking-wider hover:bg-[#C4C4C4] transition-colors cursor-pointer whitespace-nowrap"
            >
              CLOSE
            </button>
            <button
              type="button"
              onClick={handleConfirmAccount}
              className={`w-full py-3.5 text-[13px] font-bold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap ${
                isSenderNumberValid ? 'text-white hover:opacity-95' : 'bg-[#C6C6C6] text-[#4A4A4A] hover:bg-[#BBBBBB]'
              }`}
              style={isSenderNumberValid ? { backgroundColor: currentTheme.ink } : undefined}
            >
              CONFIRM
            </button>
          </footer>
        </article>
      )}

      {/* STEP 3: SELECTED PAYMENT GATEWAY & GUIDE VIEW */}
      {step === 'gateway' && (
        <article
          className="w-full max-w-sm bg-white shadow-2xl overflow-hidden border border-[#D9D9D9]"
          aria-label="Payment Gateway Details"
        >
          <header className="bg-white px-4 py-3 border-b border-[#D9D9D9] flex items-center justify-between">
            <button
              type="button"
              onClick={() => setStep('account')}
              aria-label="Back to Account Number"
              className="inline-flex items-center justify-center w-9 h-9 rounded-full text-[#333333] hover:bg-[#F5F5F5] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            {currentTheme.wideLogo ? (
              <img
                src={currentTheme.wideLogo}
                alt={currentTheme.name}
                className="h-9 w-auto object-contain"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="flex items-center gap-1.5 text-[15px] font-semibold text-[#333333]">
                <Landmark className="w-5 h-5" style={{ color: currentTheme.ink }} />
                <span>{currentTheme.name}</span>
              </div>
            )}

            <div className="w-9 h-9" aria-hidden="true" />
          </header>

          {currentTheme.accentStrip && (
            <div
              className="h-1.5 w-full"
              style={{ backgroundColor: currentTheme.accentStrip }}
              aria-hidden="true"
            />
          )}

          <section className="bg-white px-4 py-3 flex items-center justify-between gap-2 border-b border-[#D9D9D9]">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 shrink-0 rounded-full bg-[#F7F7F7] border border-[#D9D9D9] flex items-center justify-center">
                <ShoppingCart className="w-4 h-4 text-[#A67C52]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-[15px] font-medium text-[#333333] truncate">
                  {invoice.businessName}
                </h2>
                <p className="text-[12px] text-[#757575] tabular-nums truncate">
                  Invoice: {invoice.invoiceRef}
                </p>
              </div>
            </div>
            <span className="text-[20px] font-semibold text-[#333333] tabular-nums shrink-0">
              {formattedAmount}
            </span>
          </section>

          <div
            className="px-4 py-4 flex flex-col gap-3.5 text-white"
            style={{ backgroundColor: currentTheme.bg }}
          >
            {/* Sub-method tabs (Personal / Payment / Cash Out) */}
            {currentTheme.hasTabs && (
              <div
                className="grid grid-cols-3 gap-1 p-1 rounded-md border border-white/25"
                style={{ backgroundColor: currentTheme.deep }}
              >
                {(['PERSONAL', 'MERCHANT', 'AGENT'] as SubTab[]).map((sub) => {
                  const isActive = selectedSubTab === sub;
                  const hasAcc = availableSubTabs[sub];
                  return (
                    <button
                      key={sub}
                      type="button"
                      disabled={!hasAcc}
                      onClick={() => setSelectedSubTab(sub)}
                      title={
                        hasAcc
                          ? SUB_TAB_META[sub].label
                          : `${SUB_TAB_META[sub].label} number not added by shop`
                      }
                      className={`px-2 py-1.5 rounded-sm text-[12px] font-semibold text-center transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-white shadow-xs cursor-pointer'
                          : hasAcc
                          ? 'text-white/95 hover:bg-white/10 cursor-pointer'
                          : 'text-white/40 cursor-not-allowed'
                      }`}
                      style={isActive ? { color: currentTheme.ink } : undefined}
                    >
                      {SUB_TAB_META[sub].label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Copyable Account Number Box (automatically rotated per order across linked phones) */}
            <div className="rounded-md border border-white/45 px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5 min-w-0">
                <span className="text-[11px] font-semibold text-white/90 uppercase tracking-wider">
                  {currentTheme.hasTabs
                    ? SUB_TAB_META[selectedSubTab].numberTitle
                    : `${activeAccount?.accountHolderName || 'VERIFIED'} · BANK ACCOUNT`}
                </span>
                <span className="text-[22px] font-semibold text-white tabular-nums tracking-wide font-mono">
                  {activeAccount?.accountNumber || 'Unavailable'}
                </span>
                {activeAccount?.accountHolderName && currentTheme.hasTabs && (
                  <span className="text-[11px] text-white/80 truncate">
                    Holder: {activeAccount.accountHolderName}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleCopyNumber}
                aria-label="Copy account number"
                className="w-10 h-10 shrink-0 rounded-full text-white flex items-center justify-center hover:opacity-90 transition-opacity cursor-pointer"
                style={{ backgroundColor: currentTheme.deep }}
              >
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>

            {/* Step-by-step instructions */}
            <ol className="flex flex-col gap-2.5 text-[13px] leading-relaxed text-white">
              {instructionsList.map((text, idx) => (
                <li key={idx} className="flex items-start gap-2.5">
                  <span
                    className="w-5 h-5 shrink-0 rounded-full bg-white text-[11px] font-bold flex items-center justify-center mt-0.5 tabular-nums"
                    style={{ color: currentTheme.ink }}
                  >
                    {idx + 1}
                  </span>
                  <span>{text}</span>
                </li>
              ))}
            </ol>

            {/* Special instruction notice */}
            <div
              className="rounded-md border border-white/30 px-3 py-2.5 flex items-start gap-2"
              style={{ backgroundColor: currentTheme.deep }}
            >
              <Info className="w-4 h-4 text-white shrink-0 mt-0.5" />
              <p className="text-[12px] text-white/95 leading-snug">
                <strong>বিশেষ নির্দেশনা:</strong> প্রতিটি লেনদেন সম্পন্ন হওয়ার পর প্রেরক নম্বর ও{' '}
                Transaction ID সংরক্ষণ করুন। ঠিক {formattedAmount} পাঠালে অটো-ভেরিফাই হবে।
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setSubmitError(null);
                setStep('verify');
              }}
              className="w-full py-3 rounded-xs bg-white text-[13px] font-bold uppercase tracking-wider shadow-sm hover:bg-[#F7F7F7] transition-colors cursor-pointer whitespace-nowrap"
              style={{ color: currentTheme.ink }}
            >
              VERIFY TRANSACTION ID
            </button>
          </div>
        </article>
      )}

      {/* STEP 4: TRANSACTION VERIFICATION VIEW */}
      {step === 'verify' && (
        <article
          className="w-full max-w-sm bg-white shadow-2xl overflow-hidden border border-[#D9D9D9]"
          aria-label="Verify Transaction ID"
        >
          {/* Top Brand Header */}
          <header className="bg-white px-4 py-3 flex items-center justify-center">
            {renderProviderBrandHeader()}
          </header>

          {/* Signature Divider Bar */}
          <div
            className="h-1.5 w-full"
            style={{ backgroundColor: currentTheme.divider }}
            aria-hidden="true"
          />

          {/* Merchant Summary Strip */}
          <section className="bg-white px-3.5 py-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-10 h-10 shrink-0 rounded-full border border-[#D9D9D9] bg-white flex items-center justify-center">
                <ShoppingCart
                  className="w-4 h-4"
                  style={{ color: selectedMethod === 'BKASH' ? '#A67C52' : currentTheme.ink }}
                />
              </div>
              <div className="flex flex-col min-w-0">
                <h2 className="text-[14px] font-normal text-[#333333] leading-5 truncate">
                  {invoice.businessName}
                </h2>
                <p className="text-[13px] text-[#757575] tabular-nums truncate">
                  Invoice: {invoice.businessRef}
                </p>
              </div>
            </div>
            <div className="shrink-0">
              <span className="text-[22px] font-semibold text-[#333333] tabular-nums">
                {formattedAmount}
              </span>
            </div>
          </section>

          {/* Faceted Low-Poly Geometric Transaction ID Entry Zone */}
          <section
            className="relative px-4 py-6 overflow-hidden text-white"
            style={{ backgroundColor: currentTheme.bg }}
          >
            <svg
              viewBox="0 0 380 180"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full pointer-events-none"
              aria-hidden="true"
            >
              <rect width="380" height="180" fill={currentTheme.bg} />
              <polygon points="0,0 95,0 45,65" fill={currentTheme.poly[1]} />
              <polygon points="95,0 190,0 135,55" fill={currentTheme.bg} />
              <polygon points="190,0 285,0 245,70" fill={currentTheme.poly[1]} />
              <polygon points="285,0 380,0 340,60" fill={currentTheme.poly[0]} />
              <polygon points="0,0 45,65 0,120" fill={currentTheme.bg} />
              <polygon points="95,0 135,55 45,65" fill={currentTheme.poly[0]} />
              <polygon points="190,0 245,70 135,55" fill={currentTheme.poly[1]} />
              <polygon points="285,0 340,60 245,70" fill={currentTheme.bg} />
              <polygon points="380,0 380,95 340,60" fill={currentTheme.poly[1]} />
              <polygon points="45,65 135,55 90,130" fill={currentTheme.poly[2]} />
              <polygon points="135,55 245,70 195,125" fill={currentTheme.poly[0]} />
              <polygon points="245,70 340,60 295,135" fill={currentTheme.poly[1]} />
              <polygon points="0,120 45,65 90,130" fill={currentTheme.poly[0]} />
              <polygon points="135,55 195,125 90,130" fill={currentTheme.bg} />
              <polygon points="245,70 295,135 195,125" fill={currentTheme.poly[2]} />
              <polygon points="340,60 380,95 295,135" fill={currentTheme.bg} />
              <polygon points="0,120 90,130 50,180 0,180" fill={currentTheme.poly[3]} />
              <polygon points="90,130 195,125 140,180 50,180" fill={currentTheme.poly[1]} />
              <polygon points="195,125 295,135 245,180 140,180" fill={currentTheme.poly[0]} />
              <polygon points="295,135 380,95 380,180 245,180" fill={currentTheme.poly[3]} />
            </svg>

            <form
              id="trx-verify-form"
              onSubmit={(e) => {
                e.preventDefault();
                handleSubmitVerification(false);
              }}
              className="relative z-10 flex flex-col items-center gap-3.5"
            >
              <label
                htmlFor="checkout-trx-input"
                className="w-full flex flex-col items-center gap-3"
              >
                <span className="text-[14px] font-normal text-white text-center">
                  {isBankMethod
                    ? 'Enter Bank Reference / Transaction ID'
                    : `Enter ${currentTheme.name} Transaction ID (TrxID)`}
                </span>
                <input
                  id="checkout-trx-input"
                  type="text"
                  maxLength={32}
                  autoComplete="off"
                  value={trxId}
                  onChange={(e) => {
                    setTrxId(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''));
                    setSubmitError(null);
                  }}
                  placeholder={`e.g ${currentTheme.trxPlaceholder}`}
                  className="w-full bg-white text-[#333333] placeholder:text-[#8E8E8E] border border-[#D9D9D9] rounded-none px-3 py-2 text-[14px] text-center uppercase tracking-wider font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-white"
                />
              </label>

              <p className="text-[13px] text-white text-center leading-snug">
                {isBankMethod
                  ? `Find the Reference / TrxID in your bank transfer receipt (To: ${activeAccount?.accountNumber || 'Verified Bank'}).`
                  : `Find the Transaction ID in your ${currentTheme.name} SMS or app Inbox.`}
              </p>

              {senderNumber.trim() ? (
                <div className="text-[12px] text-white/90 text-center tabular-nums">
                  From: <strong className="font-mono">{senderNumber}</strong>{' '}
                  <button
                    type="button"
                    onClick={() => setStep('account')}
                    className="underline font-semibold hover:text-white cursor-pointer ml-1"
                  >
                    Change
                  </button>
                </div>
              ) : (
                <div className="w-full space-y-1">
                  <label
                    htmlFor="checkout-sender-fallback"
                    className="block text-[12px] text-white/95 text-center"
                  >
                    {isBankMethod ? 'Your Bank Account / Mobile Number' : `Your ${currentTheme.name} Account number`}
                  </label>
                  <input
                    id="checkout-sender-fallback"
                    type="text"
                    value={senderNumber}
                    onChange={(e) => {
                      setSenderNumber(e.target.value);
                      setSubmitError(null);
                    }}
                    placeholder="e.g 01XXXXXXXXX"
                    className="w-full bg-white text-[#333333] placeholder:text-[#8E8E8E] border border-[#D9D9D9] rounded-none px-3 py-1.5 text-[13px] text-center font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-white"
                  />
                </div>
              )}

              {submitError && (
                <div
                  className="w-full px-3 py-2 text-xs text-center bg-black/35 border border-white/30 text-white flex items-center justify-center gap-1.5"
                  role="status"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              <button
                type="button"
                disabled={submitting}
                onClick={() => handleSubmitVerification(true)}
                className="text-[11px] text-white/85 underline hover:text-white text-center cursor-pointer disabled:opacity-50"
              >
                TrxID খুঁজে পাচ্ছেন না? ম্যানুয়াল অ্যাডমিন রিভিউয়ের জন্য পাঠান
              </button>
            </form>
          </section>

          {/* Split Bottom Action Bar */}
          <footer className="grid grid-cols-2 divide-x divide-[#D9D9D9] border-t border-[#D9D9D9]">
            <button
              type="button"
              onClick={() => setStep('gateway')}
              className="w-full py-3.5 bg-[#D4D4D4] text-[#333333] text-[13px] font-bold uppercase tracking-wider hover:bg-[#C4C4C4] transition-colors cursor-pointer whitespace-nowrap"
            >
              BACK
            </button>

            <button
              type="submit"
              form="trx-verify-form"
              disabled={submitting}
              className={`w-full py-3.5 text-[13px] font-bold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap flex items-center justify-center gap-1.5 disabled:opacity-60 ${
                isTrxIdValid ? 'text-white hover:opacity-95' : 'bg-[#C6C6C6] text-[#4A4A4A] hover:bg-[#BBBBBB]'
              }`}
              style={isTrxIdValid ? { backgroundColor: currentTheme.ink } : undefined}
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{submitting ? 'VERIFYING...' : 'VERIFY'}</span>
            </button>
          </footer>
        </article>
      )}

      {/* STEP 4: PAYMENT RECEIPT / LIVE VERIFICATION STATUS */}
      {step === 'receipt' && (
        <article
          className="w-full max-w-sm bg-white shadow-2xl overflow-hidden border border-[#D9D9D9]"
          aria-label="Payment Receipt"
        >
          <header className="bg-white px-4 py-3 border-b border-[#D9D9D9] flex items-center justify-between">
            <div className="flex items-center gap-2">
              {currentTheme.wideLogo ? (
                <img
                  src={currentTheme.wideLogo}
                  alt={currentTheme.name}
                  className="h-8 w-auto object-contain"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="flex items-center gap-1.5 text-[15px] font-semibold text-[#333333]">
                  <Landmark className="w-5 h-5" style={{ color: currentTheme.ink }} />
                  <span>{currentTheme.name}</span>
                </div>
              )}
            </div>

            <span
              className={`text-[12px] font-bold uppercase tracking-wide ${
                invoice.status === 'PAID'
                  ? 'text-emerald-700'
                  : ['EXPIRED', 'REJECTED', 'REVERSED', 'FAILED'].includes(invoice.status)
                  ? 'text-red-700'
                  : 'text-amber-700'
              }`}
            >
              {invoice.status === 'PAID'
                ? 'Paid'
                : invoice.status === 'AUTO_VERIFICATION_PENDING'
                ? 'Checking SMS'
                : invoice.status === 'MANUAL_VERIFICATION_PENDING' || invoice.status === 'OVERPAID'
                ? 'Review Pending'
                : invoice.status === 'FAILED'
                ? 'Failed'
                : invoice.status}
            </span>
          </header>

          <div
            className="h-1 w-full"
            style={{ backgroundColor: currentTheme.accentStrip || currentTheme.bg }}
            aria-hidden="true"
          />

          <section className="px-4 py-6 flex flex-col items-center gap-4 text-center bg-[#F7F7F7]">
            {invoice.status === 'PAID' ? (
              <div className="w-16 h-16 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center">
                <CheckCircle2 className="w-8 h-8" />
              </div>
            ) : ['EXPIRED', 'REJECTED', 'REVERSED', 'FAILED'].includes(invoice.status) ? (
              <div className="w-16 h-16 rounded-full bg-red-50 border border-red-200 text-red-700 flex items-center justify-center">
                <XCircle className="w-8 h-8" />
              </div>
            ) : (
              <div className="w-16 h-16 rounded-full bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center">
                {invoice.status === 'AUTO_VERIFICATION_PENDING' ? (
                  <Loader2 className="w-8 h-8 animate-spin" />
                ) : (
                  <Clock className="w-8 h-8" />
                )}
              </div>
            )}

            <div className="space-y-1">
              <h2 className="text-[21px] font-semibold text-[#333333]">
                {invoice.status === 'PAID'
                  ? 'Payment Confirmed'
                  : invoice.status === 'AUTO_VERIFICATION_PENDING'
                  ? 'Checking Payment SMS...'
                  : invoice.status === 'MANUAL_VERIFICATION_PENDING'
                  ? 'Submitted for Review'
                  : invoice.status === 'OVERPAID'
                  ? 'Overpayment Under Review'
                  : `Payment ${invoice.status}`}
              </h2>
              <p className="text-[13px] text-[#757575] leading-relaxed">
                {invoice.status === 'PAID'
                  ? 'আপনার পেমেন্টটি সফলভাবে যাচাই ও সম্পন্ন হয়েছে'
                  : invoice.status === 'AUTO_VERIFICATION_PENDING'
                  ? 'আপনার TrxID জমা হয়েছে। ফোনে SMS কনফার্মেশন আসলেই স্বয়ংক্রিয়ভাবে Paid হয়ে যাবে।'
                  : invoice.status === 'MANUAL_VERIFICATION_PENDING'
                  ? submitOutcomeReason ||
                    lastAttempt?.reviewReason ||
                    'আপনার পেমেন্ট তথ্য অ্যাডমিনের ম্যানুয়াল রিভিউয়ের জন্য জমা হয়েছে।'
                  : invoice.status === 'OVERPAID'
                  ? 'নির্ধারিত টাকার চেয়ে বেশি পাঠানো হয়েছে। অ্যাডমিন যাচাই করে অনুমোদন করবেন।'
                  : invoice.status === 'FAILED'
                  ? 'পেমেন্টটি যাচাই করা যায়নি বা ব্যর্থ হয়েছে।'
                  : 'এই ইনভয়েসটির মেয়াদ শেষ হয়েছে বা বাতিল করা হয়েছে।'}
              </p>
            </div>

            <div className="text-[28px] font-semibold text-[#333333] tabular-nums font-mono">
              {formattedAmount}
            </div>

            <div className="w-full bg-white border border-[#D9D9D9] rounded-sm p-3.5 flex flex-col gap-2.5 text-left text-[13px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#757575]">Merchant</span>
                <span className="font-medium text-[#333333] truncate">{invoice.businessName}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#757575]">Order / Invoice</span>
                <span className="font-mono text-[#333333] tabular-nums">
                  {invoice.businessRef} · {invoice.invoiceRef}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#757575]">Method</span>
                <span className="font-medium text-[#333333]">
                  {lastAttempt?.providerName || subLabelText}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#757575]">Transaction ID</span>
                <span className="font-mono font-semibold text-[#333333] uppercase tabular-nums">
                  {displayTrxId}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#757575]">Time</span>
                <span className="text-[#333333] tabular-nums">
                  {formatReceiptTime(invoice.paidAt || lastAttempt?.createdAt)}
                </span>
              </div>
            </div>

            {invoice.status === 'AUTO_VERIFICATION_PENDING' && (
              <div className="w-full flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadCheckout(true)}
                  className="flex-1 py-2.5 px-3 bg-white border border-[#D9D9D9] text-xs font-semibold text-[#333333] hover:bg-[#FAFAFA] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Check Status Now</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep('verify')}
                  className="py-2.5 px-3 bg-white border border-[#D9D9D9] text-xs font-semibold text-[#757575] hover:text-[#333333] cursor-pointer"
                >
                  Edit TrxID
                </button>
              </div>
            )}
          </section>

          <footer className="border-t border-[#D9D9D9]">
            <button
              type="button"
              onClick={handleDone}
              className="w-full py-3.5 text-white text-[13px] font-bold uppercase tracking-wider hover:opacity-95 transition-opacity cursor-pointer"
              style={{ backgroundColor: currentTheme.ink }}
            >
              {safeReturnUrl ? 'RETURN TO SHOP' : 'DONE'}
            </button>
          </footer>
        </article>
      )}

      <div className="mt-4 flex items-center gap-1.5 text-[11px] text-[#6B7280]">
        <ShieldCheck className="w-3.5 h-3.5 text-[#4B5563]" />
        <span>Secured by Dhroon PayLedger Verification Engine</span>
      </div>
    </div>
  );
}
