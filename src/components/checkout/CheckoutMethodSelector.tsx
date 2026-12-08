import React from 'react';
import { Landmark } from 'lucide-react';
import {
  CheckoutPaymentOption,
  PROVIDER_THEMES,
  ProviderTheme,
  PublicCheckoutInvoice,
} from './checkoutTypes';

interface CheckoutMethodSelectorProps {
  invoice: PublicCheckoutInvoice;
  formattedAmount: string;
  currentTheme: ProviderTheme;
  paymentOptions: CheckoutPaymentOption[];
  orderedCards: string[];
  optionByCode: Map<string, CheckoutPaymentOption>;
  selectedMethod: string;
  activeOption?: CheckoutPaymentOption;
  cancelledMessage: string | null;
  hasExitTarget: boolean;
  onSelectMethod: (code: string) => void;
  onClose: () => void;
  onContinue: () => void;
}

export function CheckoutMethodSelector({
  invoice,
  formattedAmount,
  currentTheme,
  paymentOptions,
  orderedCards,
  optionByCode,
  selectedMethod,
  activeOption,
  cancelledMessage,
  hasExitTarget,
  onSelectMethod,
  onClose,
  onContinue,
}: CheckoutMethodSelectorProps) {
  return (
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
            divider: '#0F4C5C',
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
              onClick={() => onSelectMethod(code)}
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
          onClick={onClose}
          className="w-full py-3.5 bg-[#D4D4D4] text-[#333333] text-[13px] font-bold uppercase tracking-wider hover:bg-[#C4C4C4] transition-colors cursor-pointer whitespace-nowrap"
        >
          {hasExitTarget ? 'CLOSE' : 'CLOSE'}
        </button>
        <button
          type="button"
          onClick={onContinue}
          disabled={!activeOption || activeOption.accounts.length === 0}
          className="w-full py-3.5 text-white text-[13px] font-bold uppercase tracking-wider transition-opacity hover:opacity-95 disabled:opacity-45 cursor-pointer whitespace-nowrap"
          style={{ backgroundColor: currentTheme.ink }}
        >
          CONTINUE
        </button>
      </footer>
    </article>
  );
}
