import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import { apiFetch, formatMinor } from '../../lib/api';
import {
  CheckoutPayload,
  CheckoutPaymentOption,
  CheckoutStep,
  ORDERED_PROVIDER_CODES,
  PROVIDER_THEMES,
  ProviderTheme,
  sanitizeReturnUrl,
  SUB_TAB_META,
  SubmitCheckoutResponse,
  SubTab,
} from './checkoutTypes';
import { CheckoutMethodSelector } from './CheckoutMethodSelector';
import {
  CheckoutAccountStep,
  CheckoutGatewayStep,
} from './CheckoutAccountAndGatewaySteps';
import {
  CheckoutReceiptStep,
  CheckoutVerifyStep,
} from './CheckoutVerifyAndReceiptSteps';

export type {
  CheckoutAccount,
  CheckoutPaymentOption,
  PublicCheckoutInvoice,
  LastAttemptSummary,
  CheckoutPayload,
} from './checkoutTypes';

interface HostedCheckoutPageProps {
  invoiceRef: string;
  returnUrl?: string | null;
  onExit?: () => void;
  embedded?: boolean;
  demoPayload?: CheckoutPayload | null;
  demoUsedTxIds?: string[];
  onDemoComplete?: (payload: CheckoutPayload) => void;
  onCheckoutComplete?: (payload: CheckoutPayload) => void;
}

export function HostedCheckoutPage({
  invoiceRef,
  returnUrl,
  onExit,
  embedded = false,
  demoPayload = null,
  demoUsedTxIds = [],
  onDemoComplete,
  onCheckoutComplete,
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

        if (res.paymentOptions.length > 0) {
          setSelectedMethod((prev) => {
            if (res.invoice.lockedProviderCode) return res.invoice.lockedProviderCode;
            if (res.paymentOptions.some((o) => o.providerCode === prev)) return prev;
            return res.paymentOptions[0].providerCode;
          });
        } else if (res.invoice.lockedProviderCode) {
          setSelectedMethod(res.invoice.lockedProviderCode);
        }

        if (res.invoice.status === 'PAID') {
          if (res.lastAttempt?.providerCode) setSelectedMethod(res.lastAttempt.providerCode);
          setStep('receipt');
          setPolling(false);
          onCheckoutComplete?.(res);
        } else if (
          res.invoice.status === 'MANUAL_VERIFICATION_PENDING' ||
          res.invoice.status === 'OVERPAID'
        ) {
          if (res.lastAttempt?.providerCode) setSelectedMethod(res.lastAttempt.providerCode);
          setStep('receipt');
          setPolling(false);
          onCheckoutComplete?.(res);
        } else if (res.invoice.status === 'AUTO_VERIFICATION_PENDING') {
          if (res.lastAttempt?.providerCode) setSelectedMethod(res.lastAttempt.providerCode);
          if (!silent) setStep('receipt');
          setPolling(true);
        } else if (['EXPIRED', 'REJECTED', 'REVERSED', 'FAILED'].includes(res.invoice.status)) {
          if (res.lastAttempt?.providerCode) setSelectedMethod(res.lastAttempt.providerCode);
          setStep('receipt');
          setPolling(false);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Unable to load payment page.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [invoiceRef, demoPayload, onCheckoutComplete]
  );

  useEffect(() => {
    loadCheckout(false);
  }, [loadCheckout]);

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

    if (isBankMethod) {
      if (cleanedSender.length < 6) {
        setSubmitError('অনুগ্রহ করে আপনার সঠিক ব্যাংক অ্যাকাউন্ট বা মোবাইল নম্বর দিন (কমপক্ষে ৬ অক্ষর)।');
        return;
      }
    } else if (!/^01\d{9}$/.test(cleanedSender)) {
      setSubmitError(`অনুগ্রহ করে সঠিক ১১ ডিজিটের ${currentTheme.name} নম্বর দিন (01XXXXXXXXX)।`);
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

      const nextPayload: CheckoutPayload = {
        invoice: res.invoice,
        paymentOptions: res.paymentOptions,
        lastAttempt: res.lastAttempt,
      };
      setData(nextPayload);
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

      if (res.invoice.status === 'AUTO_VERIFICATION_PENDING') {
        setPolling(true);
        setStep('receipt');
        onCheckoutComplete?.(nextPayload);
      } else {
        setPolling(false);
        setStep('receipt');
        onCheckoutComplete?.(nextPayload);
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

      {step === 'selector' && (
        <CheckoutMethodSelector
          invoice={invoice}
          formattedAmount={formattedAmount}
          currentTheme={currentTheme}
          paymentOptions={paymentOptions}
          orderedCards={orderedCards}
          optionByCode={optionByCode}
          selectedMethod={selectedMethod}
          activeOption={activeOption}
          cancelledMessage={cancelledMessage}
          hasExitTarget={Boolean(safeReturnUrl || onExit)}
          onSelectMethod={(code) => {
            setSelectedMethod(code);
            setSelectedSubTab('PERSONAL');
            setCancelledMessage(null);
          }}
          onClose={() => {
            if (safeReturnUrl || onExit) {
              handleDone();
            } else {
              setCancelledMessage('পেমেন্ট নির্বাচন বাতিল করা হয়েছে। চাইলে আবার বেছে নিতে পারেন।');
            }
          }}
          onContinue={handleContinueFromSelector}
        />
      )}

      {step === 'account' && (
        <CheckoutAccountStep
          invoice={invoice}
          formattedAmount={formattedAmount}
          selectedMethod={selectedMethod}
          currentTheme={currentTheme}
          isBankMethod={isBankMethod}
          senderNumber={senderNumber}
          isSenderNumberValid={isSenderNumberValid}
          showTerms={showTerms}
          accountError={accountError}
          accountInputRef={accountInputRef}
          onChangeSender={(val) => {
            setSenderNumber(val);
            setAccountError(null);
          }}
          onToggleTerms={() => setShowTerms((v) => !v)}
          onBack={() => {
            setAccountError(null);
            setShowTerms(false);
            setStep('selector');
          }}
          onConfirm={handleConfirmAccount}
        />
      )}

      {step === 'gateway' && (
        <CheckoutGatewayStep
          invoice={invoice}
          formattedAmount={formattedAmount}
          currentTheme={currentTheme}
          selectedSubTab={selectedSubTab}
          availableSubTabs={availableSubTabs}
          activeAccount={activeAccount}
          copied={copied}
          instructionsList={instructionsList}
          onBack={() => setStep('account')}
          onSelectSubTab={setSelectedSubTab}
          onCopyNumber={handleCopyNumber}
          onProceedToVerify={() => {
            setSubmitError(null);
            setStep('verify');
          }}
        />
      )}

      {step === 'verify' && (
        <CheckoutVerifyStep
          invoice={invoice}
          formattedAmount={formattedAmount}
          selectedMethod={selectedMethod}
          currentTheme={currentTheme}
          isBankMethod={isBankMethod}
          activeAccount={activeAccount}
          senderNumber={senderNumber}
          trxId={trxId}
          isTrxIdValid={isTrxIdValid}
          submitting={submitting}
          submitError={submitError}
          onChangeTrxId={(val) => {
            setTrxId(val);
            setSubmitError(null);
          }}
          onChangeSender={(val) => {
            setSenderNumber(val);
            setSubmitError(null);
          }}
          onEditAccountStep={() => setStep('account')}
          onBackToGateway={() => setStep('gateway')}
          onSubmitVerification={handleSubmitVerification}
        />
      )}

      {step === 'receipt' && (
        <CheckoutReceiptStep
          invoice={invoice}
          lastAttempt={lastAttempt}
          currentTheme={currentTheme}
          formattedAmount={formattedAmount}
          subLabelText={subLabelText}
          displayTrxId={displayTrxId}
          submitOutcomeReason={submitOutcomeReason}
          safeReturnUrl={safeReturnUrl}
          onRefreshStatus={() => loadCheckout(true)}
          onEditTrxId={() => setStep('verify')}
          onDone={handleDone}
        />
      )}

      <div className="mt-4 flex items-center gap-1.5 text-[11px] text-[#6B7280]">
        <ShieldCheck className="w-3.5 h-3.5 text-[#4B5563]" />
        <span>Secured by Dhroon PayLedger Verification Engine</span>
      </div>
    </div>
  );
}
