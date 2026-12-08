import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Landmark,
  Loader2,
  RefreshCw,
  ShoppingCart,
  XCircle,
} from 'lucide-react';
import {
  CheckoutAccount,
  formatReceiptTime,
  LastAttemptSummary,
  ProviderTheme,
  PublicCheckoutInvoice,
} from './checkoutTypes';
import { LowPolyBackground, ProviderBrandHeader } from './CheckoutBrandHeader';

interface CheckoutVerifyStepProps {
  invoice: PublicCheckoutInvoice;
  formattedAmount: string;
  selectedMethod: string;
  currentTheme: ProviderTheme;
  isBankMethod: boolean;
  activeAccount: CheckoutAccount | null;
  senderNumber: string;
  trxId: string;
  isTrxIdValid: boolean;
  submitting: boolean;
  submitError: string | null;
  onChangeTrxId: (val: string) => void;
  onChangeSender: (val: string) => void;
  onEditAccountStep: () => void;
  onBackToGateway: () => void;
  onSubmitVerification: (allowWithoutTrxId: boolean) => void;
}

export function CheckoutVerifyStep({
  invoice,
  formattedAmount,
  selectedMethod,
  currentTheme,
  isBankMethod,
  activeAccount,
  senderNumber,
  trxId,
  isTrxIdValid,
  submitting,
  submitError,
  onChangeTrxId,
  onChangeSender,
  onEditAccountStep,
  onBackToGateway,
  onSubmitVerification,
}: CheckoutVerifyStepProps) {
  return (
    <article
      className="w-full max-w-sm bg-white shadow-2xl overflow-hidden border border-[#D9D9D9]"
      aria-label="Verify Transaction ID"
    >
      <header className="bg-white px-4 py-3 flex items-center justify-center">
        <ProviderBrandHeader selectedMethod={selectedMethod} currentTheme={currentTheme} />
      </header>

      <div
        className="h-1.5 w-full"
        style={{ backgroundColor: currentTheme.divider }}
        aria-hidden="true"
      />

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

      <section
        className="relative px-4 py-6 overflow-hidden text-white"
        style={{ backgroundColor: currentTheme.bg }}
      >
        <LowPolyBackground bg={currentTheme.bg} poly={currentTheme.poly} />

        <form
          id="trx-verify-form"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmitVerification(false);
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
              onChange={(e) =>
                onChangeTrxId(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))
              }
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
                onClick={onEditAccountStep}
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
                {isBankMethod
                  ? 'Your Bank Account / Mobile Number'
                  : `Your ${currentTheme.name} Account number`}
              </label>
              <input
                id="checkout-sender-fallback"
                type="text"
                value={senderNumber}
                onChange={(e) => onChangeSender(e.target.value)}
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
            onClick={() => onSubmitVerification(true)}
            className="text-[11px] text-white/85 underline hover:text-white text-center cursor-pointer disabled:opacity-50"
          >
            TrxID খুঁজে পাচ্ছেন না? ম্যানুয়াল অ্যাডমিন রিভিউয়ের জন্য পাঠান
          </button>
        </form>
      </section>

      <footer className="grid grid-cols-2 divide-x divide-[#D9D9D9] border-t border-[#D9D9D9]">
        <button
          type="button"
          onClick={onBackToGateway}
          className="w-full py-3.5 bg-[#D4D4D4] text-[#333333] text-[13px] font-bold uppercase tracking-wider hover:bg-[#C4C4C4] transition-colors cursor-pointer whitespace-nowrap"
        >
          BACK
        </button>

        <button
          type="submit"
          form="trx-verify-form"
          disabled={submitting}
          className={`w-full py-3.5 text-[13px] font-bold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap flex items-center justify-center gap-1.5 disabled:opacity-60 ${
            isTrxIdValid
              ? 'text-white hover:opacity-95'
              : 'bg-[#C6C6C6] text-[#4A4A4A] hover:bg-[#BBBBBB]'
          }`}
          style={isTrxIdValid ? { backgroundColor: currentTheme.ink } : undefined}
        >
          {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
          <span>{submitting ? 'VERIFYING...' : 'VERIFY'}</span>
        </button>
      </footer>
    </article>
  );
}

interface CheckoutReceiptStepProps {
  invoice: PublicCheckoutInvoice;
  lastAttempt: LastAttemptSummary | null;
  currentTheme: ProviderTheme;
  formattedAmount: string;
  subLabelText: string;
  displayTrxId: string;
  submitOutcomeReason: string | null;
  safeReturnUrl: string | null;
  onRefreshStatus: () => void;
  onEditTrxId: () => void;
  onDone: () => void;
}

export function CheckoutReceiptStep({
  invoice,
  lastAttempt,
  currentTheme,
  formattedAmount,
  subLabelText,
  displayTrxId,
  submitOutcomeReason,
  safeReturnUrl,
  onRefreshStatus,
  onEditTrxId,
  onDone,
}: CheckoutReceiptStepProps) {
  return (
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
              onClick={onRefreshStatus}
              className="flex-1 py-2.5 px-3 bg-white border border-[#D9D9D9] text-xs font-semibold text-[#333333] hover:bg-[#FAFAFA] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Check Status Now</span>
            </button>
            <button
              type="button"
              onClick={onEditTrxId}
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
          onClick={onDone}
          className="w-full py-3.5 text-white text-[13px] font-bold uppercase tracking-wider hover:opacity-95 transition-opacity cursor-pointer"
          style={{ backgroundColor: currentTheme.ink }}
        >
          {safeReturnUrl ? 'RETURN TO SHOP' : 'DONE'}
        </button>
      </footer>
    </article>
  );
}
