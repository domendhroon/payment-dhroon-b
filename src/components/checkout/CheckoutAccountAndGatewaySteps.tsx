import React from 'react';
import { ArrowLeft, Check, Copy, Info, Landmark, ShoppingCart } from 'lucide-react';
import {
  CheckoutAccount,
  ProviderTheme,
  PublicCheckoutInvoice,
  SUB_TAB_META,
  SubTab,
} from './checkoutTypes';
import { LowPolyBackground, ProviderBrandHeader } from './CheckoutBrandHeader';

interface CheckoutAccountStepProps {
  invoice: PublicCheckoutInvoice;
  formattedAmount: string;
  selectedMethod: string;
  currentTheme: ProviderTheme;
  isBankMethod: boolean;
  senderNumber: string;
  isSenderNumberValid: boolean;
  showTerms: boolean;
  accountError: string | null;
  accountInputRef: React.RefObject<HTMLInputElement | null>;
  onChangeSender: (val: string) => void;
  onToggleTerms: () => void;
  onBack: () => void;
  onConfirm: () => void;
}

export function CheckoutAccountStep({
  invoice,
  formattedAmount,
  selectedMethod,
  currentTheme,
  isBankMethod,
  senderNumber,
  isSenderNumberValid,
  showTerms,
  accountError,
  accountInputRef,
  onChangeSender,
  onToggleTerms,
  onBack,
  onConfirm,
}: CheckoutAccountStepProps) {
  return (
    <article
      className="w-full max-w-sm bg-white shadow-2xl overflow-hidden border border-[#D9D9D9]"
      aria-label={`${currentTheme.name} Account Entry`}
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

      <section
        className="relative px-4 py-6 overflow-hidden"
        style={{ backgroundColor: currentTheme.bg }}
      >
        <LowPolyBackground bg={currentTheme.bg} poly={currentTheme.poly} />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm();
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
                onChangeSender(nextVal);
              }}
              placeholder={isBankMethod ? 'e.g 01XXXXXXXXX or A/C' : 'e.g 01XXXXXXXXX'}
              className="w-full bg-white text-[#333333] placeholder:text-[#8E8E8E] border border-[#D9D9D9] rounded-none px-3 py-2 text-[14px] text-center tabular-nums focus:outline-none focus:ring-2 focus:ring-white"
            />
          </label>

          <p className="text-[13px] text-white text-center leading-snug">
            By clicking on <strong className="font-bold">Confirm,</strong> you are agreeing to the{' '}
            <button
              type="button"
              onClick={onToggleTerms}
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

      <footer className="grid grid-cols-2 divide-x divide-[#D9D9D9] border-t border-[#D9D9D9]">
        <button
          type="button"
          onClick={onBack}
          className="w-full py-3.5 bg-[#D4D4D4] text-[#333333] text-[13px] font-bold uppercase tracking-wider hover:bg-[#C4C4C4] transition-colors cursor-pointer whitespace-nowrap"
        >
          CLOSE
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className={`w-full py-3.5 text-[13px] font-bold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap ${
            isSenderNumberValid
              ? 'text-white hover:opacity-95'
              : 'bg-[#C6C6C6] text-[#4A4A4A] hover:bg-[#BBBBBB]'
          }`}
          style={isSenderNumberValid ? { backgroundColor: currentTheme.ink } : undefined}
        >
          CONFIRM
        </button>
      </footer>
    </article>
  );
}

interface CheckoutGatewayStepProps {
  invoice: PublicCheckoutInvoice;
  formattedAmount: string;
  currentTheme: ProviderTheme;
  selectedSubTab: SubTab;
  availableSubTabs: Record<SubTab, boolean>;
  activeAccount: CheckoutAccount | null;
  copied: boolean;
  instructionsList: string[];
  onBack: () => void;
  onSelectSubTab: (sub: SubTab) => void;
  onCopyNumber: () => void;
  onProceedToVerify: () => void;
}

export function CheckoutGatewayStep({
  invoice,
  formattedAmount,
  currentTheme,
  selectedSubTab,
  availableSubTabs,
  activeAccount,
  copied,
  instructionsList,
  onBack,
  onSelectSubTab,
  onCopyNumber,
  onProceedToVerify,
}: CheckoutGatewayStepProps) {
  return (
    <article
      className="w-full max-w-sm bg-white shadow-2xl overflow-hidden border border-[#D9D9D9]"
      aria-label="Payment Gateway Details"
    >
      <header className="bg-white px-4 py-3 border-b border-[#D9D9D9] flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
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
                  onClick={() => onSelectSubTab(sub)}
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
            onClick={onCopyNumber}
            aria-label="Copy account number"
            className="w-10 h-10 shrink-0 rounded-full text-white flex items-center justify-center hover:opacity-90 transition-opacity cursor-pointer"
            style={{ backgroundColor: currentTheme.deep }}
          >
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          </button>
        </div>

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

        <div
          className="rounded-md border border-white/30 px-3 py-2.5 flex items-start gap-2"
          style={{ backgroundColor: currentTheme.deep }}
        >
          <Info className="w-4 h-4 text-white shrink-0 mt-0.5" />
          <p className="text-[12px] text-white/95 leading-snug">
            <strong>বিশেষ নির্দেশনা:</strong> প্রতিটি লেনদেন সম্পন্ন হওয়ার পর প্রেরক নম্বর ও Transaction
            ID সংরক্ষণ করুন। ঠিক {formattedAmount} পাঠালে অটো-ভেরিফাই হবে।
          </p>
        </div>

        <button
          type="button"
          onClick={onProceedToVerify}
          className="w-full py-3 rounded-xs bg-white text-[13px] font-bold uppercase tracking-wider shadow-sm hover:bg-[#F7F7F7] transition-colors cursor-pointer whitespace-nowrap"
          style={{ color: currentTheme.ink }}
        >
          VERIFY TRANSACTION ID
        </button>
      </div>
    </article>
  );
}
