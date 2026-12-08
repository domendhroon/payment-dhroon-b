import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Monitor,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
} from 'lucide-react';
import { apiFetch, formatMinor } from '../lib/api';
import { CheckoutPayload, HostedCheckoutPage } from './HostedCheckoutPage';

interface DemoProduct {
  id: string;
  name: string;
  edition: string;
  priceMinor: number;
}

const DEMO_PRODUCTS: DemoProduct[] = [
  {
    id: 'pos-pro',
    name: 'Dhroon POS Pro License',
    edition: '1-Year Single Branch · Instant Key',
    priceMinor: 150000,
  },
  {
    id: 'ecom-starter',
    name: 'Storefront Starter Theme',
    edition: 'Lifetime Updates · Full Source',
    priceMinor: 85000,
  },
  {
    id: 'cloud-bundle',
    name: 'Enterprise Multi-Branch Pack',
    edition: '5 Devices + Priority Support',
    priceMinor: 249000,
  },
];

function buildSampleCheckoutPayload(product: DemoProduct, orderCode: string): CheckoutPayload {
  const now = Date.now();
  return {
    invoice: {
      invoiceRef: `INV-DEMO-${orderCode}`,
      businessRef: orderCode,
      businessName: 'Dhroon Digital Store',
      expectedAmountMinor: product.priceMinor,
      currency: 'BDT',
      paymentChannel: 'MFS_TRANSFER',
      status: 'UNPAID',
      paymentStatus: 'PENDING_VERIFICATION',
      lockedProviderCode: null,
      lockedProviderName: null,
      lockedReceivingAccountId: null,
      paidAt: null,
      expiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
      createdAt: new Date(now).toISOString(),
      settledTxId: null,
    },
    paymentOptions: [
      {
        providerCode: 'BKASH',
        providerName: 'bKash',
        providerType: 'MFS',
        accounts: [
          {
            id: 'demo-bkash-personal',
            accountNumber: '01711-000111',
            accountHolderName: 'Dhroon Digital',
            accountType: 'PERSONAL',
          },
          {
            id: 'demo-bkash-merchant',
            accountNumber: '01711-222333',
            accountHolderName: 'Dhroon Digital Ltd',
            accountType: 'MERCHANT',
          },
          {
            id: 'demo-bkash-agent',
            accountNumber: '01711-444555',
            accountHolderName: 'Dhroon Counter',
            accountType: 'AGENT',
          },
        ],
      },
      {
        providerCode: 'NAGAD',
        providerName: 'Nagad',
        providerType: 'MFS',
        accounts: [
          {
            id: 'demo-nagad-personal',
            accountNumber: '01811-000222',
            accountHolderName: 'Dhroon Digital',
            accountType: 'PERSONAL',
          },
          {
            id: 'demo-nagad-merchant',
            accountNumber: '01811-333444',
            accountHolderName: 'Dhroon Digital Ltd',
            accountType: 'MERCHANT',
          },
        ],
      },
      {
        providerCode: 'ROCKET',
        providerName: 'Rocket',
        providerType: 'MFS',
        accounts: [
          {
            id: 'demo-rocket-personal',
            accountNumber: '01911-000333',
            accountHolderName: 'Dhroon Digital',
            accountType: 'PERSONAL',
          },
          {
            id: 'demo-rocket-agent',
            accountNumber: '01911-555666',
            accountHolderName: 'Dhroon Counter',
            accountType: 'AGENT',
          },
        ],
      },
      {
        providerCode: 'UPAY',
        providerName: 'Upay',
        providerType: 'MFS',
        accounts: [
          {
            id: 'demo-upay-personal',
            accountNumber: '01611-000444',
            accountHolderName: 'Dhroon Digital',
            accountType: 'PERSONAL',
          },
        ],
      },
      {
        providerCode: 'BANK_TRANSFER',
        providerName: 'Bank Transfer',
        providerType: 'BANK',
        accounts: [
          {
            id: 'demo-bank-1',
            accountNumber: '1501204892001 (BRAC Bank · Gulshan)',
            accountHolderName: 'Dhroon Digital Ltd',
            accountType: 'BANK_ACCOUNT',
          },
        ],
      },
    ],
    lastAttempt: null,
  };
}

interface WebsiteCheckoutDemoProps {
  authToken?: string | null;
  businesses?: Array<Record<string, unknown>>;
  accounts?: Array<Record<string, unknown>>;
  onExitDemo?: () => void;
  onOpenRealCheckout?: (invoiceRef: string) => void;
}

export function WebsiteCheckoutDemo({
  authToken = null,
  businesses = [],
  accounts = [],
  onExitDemo,
  onOpenRealCheckout,
}: WebsiteCheckoutDemoProps) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [flowMode, setFlowMode] = useState<'popup' | 'redirect'>('popup');
  const [selectedProductId, setSelectedProductId] = useState<string>(DEMO_PRODUCTS[0].id);
  const [orderSeq, setOrderSeq] = useState<number>(1048);

  // Live vs Interactive UI preview when signed in with verified accounts
  const verifiedAccounts = useMemo(
    () =>
      accounts.filter(
        (a) => Boolean(a.is_active) && String(a.verification_status) === 'VERIFIED'
      ),
    [accounts]
  );
  const canUseLiveData = Boolean(authToken && businesses.length > 0 && verifiedAccounts.length > 0);
  const [useLiveMode, setUseLiveMode] = useState<boolean>(false);
  const [selectedLiveBizId, setSelectedLiveBizId] = useState<string>(() =>
    businesses[0] ? String(businesses[0].id) : ''
  );

  const [gatewayOpen, setGatewayOpen] = useState<boolean>(false);
  const [liveInvoiceRef, setLiveInvoiceRef] = useState<string | null>(null);
  const [creatingLiveInvoice, setCreatingLiveInvoice] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<CheckoutPayload | null>(null);
  const [usedDemoTxIds, setUsedDemoTxIds] = useState<string[]>([]);

  const selectedProduct = useMemo(
    () => DEMO_PRODUCTS.find((p) => p.id === selectedProductId) || DEMO_PRODUCTS[0],
    [selectedProductId]
  );

  const orderCode = `ORD-${orderSeq}`;
  const samplePayload = useMemo(
    () => buildSampleCheckoutPayload(selectedProduct, orderCode),
    [selectedProduct, orderCode]
  );

  const effectiveLiveBizId =
    selectedLiveBizId && businesses.some((b) => String(b.id) === selectedLiveBizId)
      ? selectedLiveBizId
      : businesses[0]
      ? String(businesses[0].id)
      : '';

  async function handleStartWebsiteCheckout() {
    setLiveError(null);
    setCompletedResult(null);

    if (useLiveMode && authToken && effectiveLiveBizId) {
      setCreatingLiveInvoice(true);
      try {
        const res = await apiFetch<{ invoice: { invoice_ref: string } }>(
          '/api/v1/admin/invoices',
          {
            method: 'POST',
            token: authToken,
            body: {
              businessId: effectiveLiveBizId,
              businessRef: orderCode,
              expectedAmountMinor: selectedProduct.priceMinor,
              paymentChannel: 'MFS_TRANSFER',
            },
          }
        );
        setLiveInvoiceRef(res.invoice.invoice_ref);
        setGatewayOpen(true);
      } catch (err) {
        setLiveError(err instanceof Error ? err.message : 'Unable to create test invoice.');
      } finally {
        setCreatingLiveInvoice(false);
      }
      return;
    }

    setLiveInvoiceRef(null);
    setGatewayOpen(true);
  }

  function handleDemoComplete(payload: CheckoutPayload) {
    setCompletedResult(payload);
    const tx = (payload.invoice.settledTxId || payload.lastAttempt?.submittedTxId || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (tx) {
      setUsedDemoTxIds((prev) => (prev.includes(tx) ? prev : [...prev, tx]));
    }
  }

  function handleResetOrder() {
    setGatewayOpen(false);
    setLiveInvoiceRef(null);
    setCompletedResult(null);
    setLiveError(null);
    setOrderSeq((prev) => prev + 1);
  }

  const browserAddress = gatewayOpen && flowMode === 'redirect'
    ? `https://payment.dhroon.xyz/pay/${liveInvoiceRef || samplePayload.invoice.invoiceRef}`
    : completedResult
    ? `https://dhroon.digital/orders/${orderCode}/receipt`
    : 'https://dhroon.digital/checkout';

  return (
    <div className="space-y-5">
      {/* Control Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            {onExitDemo && (
              <button
                type="button"
                onClick={onExitDemo}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 mr-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
            )}
            <h2 className="text-base font-semibold text-slate-900">
              Website Checkout Demo
            </h2>
          </div>
          <p className="text-xs text-slate-500">
            আপনার ওয়েবসাইটে কাস্টমার অর্ডার করে Pay Now চাপলে কীভাবে ৫-ধাপে পেমেন্ট দেখাবে তা লাইভ টেস্ট করে দেখুন।
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Desktop / Mobile preview switch */}
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setViewport('desktop')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                viewport === 'desktop'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>Desktop</span>
            </button>
            <button
              type="button"
              onClick={() => setViewport('mobile')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                viewport === 'mobile'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>Mobile</span>
            </button>
          </div>

          {/* Popup / Redirect switch */}
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setFlowMode('popup')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                flowMode === 'popup'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Popup Modal
            </button>
            <button
              type="button"
              onClick={() => setFlowMode('redirect')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                flowMode === 'redirect'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pay Page Redirect
            </button>
          </div>

          {/* Live shop vs UI Preview toggle if signed in */}
          {canUseLiveData && (
            <div className="inline-flex items-center gap-2">
              <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setUseLiveMode(false);
                    setGatewayOpen(false);
                    setLiveInvoiceRef(null);
                    setCompletedResult(null);
                    setLiveError(null);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    !useLiveMode
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Interactive Preview
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUseLiveMode(true);
                    setGatewayOpen(false);
                    setCompletedResult(null);
                    setLiveError(null);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    useLiveMode
                      ? 'bg-white text-emerald-800 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Live Shop Test
                </button>
              </div>

              {useLiveMode && businesses.length > 1 && (
                <select
                  value={effectiveLiveBizId}
                  onChange={(e) => {
                    setSelectedLiveBizId(e.target.value);
                    setCompletedResult(null);
                    setLiveError(null);
                  }}
                  className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
                >
                  {businesses.map((b) => (
                    <option key={String(b.id)} value={String(b.id)}>
                      {String(b.name)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>
      </div>

      {liveError && (
        <div className="bg-red-50 border border-red-200 text-red-800 text-xs rounded-lg px-4 py-2.5">
          {liveError}
        </div>
      )}

      {/* Simulated Website Browser Frame */}
      <div className="flex justify-center">
        <div
          className={`w-full transition-all duration-200 bg-white border border-slate-300 rounded-xl shadow-sm overflow-hidden ${
            viewport === 'mobile' ? 'max-w-[420px]' : 'max-w-full'
          }`}
        >
          {/* Simulated Browser Chrome */}
          <div className="bg-slate-100 border-b border-slate-200 px-4 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 shrink-0" aria-hidden="true">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-300" />
              <span className="w-2.5 h-2.5 rounded-full bg-slate-300" />
              <span className="w-2.5 h-2.5 rounded-full bg-slate-300" />
            </div>

            <div className="flex-1 max-w-lg mx-auto bg-white border border-slate-200 rounded-md px-3 py-1 flex items-center gap-2 text-xs text-slate-600 font-mono truncate">
              <Globe className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span className="truncate">{browserAddress}</span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {gatewayOpen && liveInvoiceRef && onOpenRealCheckout && (
                <button
                  type="button"
                  onClick={() => onOpenRealCheckout(liveInvoiceRef)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Full Tab</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleResetOrder}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            </div>
          </div>

          {/* Browser Viewport Content */}
          <div className="relative bg-slate-50 min-h-[600px]">
            {/* Redirect Mode View: full page switches to PayLedger Hosted Checkout */}
            {gatewayOpen && flowMode === 'redirect' ? (
              <div className="py-8 px-3 sm:px-6 bg-[#E5E7EB] min-h-[600px] flex flex-col items-center justify-center">
                <div className="w-full max-w-sm mb-3 flex items-center justify-between text-xs text-slate-600">
                  <button
                    type="button"
                    onClick={() => setGatewayOpen(false)}
                    className="inline-flex items-center gap-1 font-medium text-slate-800 hover:text-black cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back to Storefront</span>
                  </button>
                  <span className="font-mono text-slate-500">
                    {useLiveMode ? 'Live Payment' : 'Interactive Demo'}
                  </span>
                </div>
                <HostedCheckoutPage
                  embedded
                  invoiceRef={liveInvoiceRef || samplePayload.invoice.invoiceRef}
                  demoPayload={useLiveMode ? null : samplePayload}
                  demoUsedTxIds={usedDemoTxIds}
                  onDemoComplete={handleDemoComplete}
                  onExit={() => setGatewayOpen(false)}
                />
              </div>
            ) : (
              /* Merchant Storefront Checkout View */
              <div className="bg-white min-h-[600px] flex flex-col justify-between">
                <div>
                  {/* Demo Merchant Storefront Header (Top Bar Contract) */}
                  <header className="border-b border-slate-200 px-5 sm:px-8 py-4 flex items-center justify-between gap-6">
                    <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
                      Dhroon Digital
                    </span>
                    {viewport === 'desktop' && (
                      <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-slate-600">
                        <span className="text-slate-900">Checkout</span>
                        <span>Licenses</span>
                        <span>Support</span>
                      </nav>
                    )}
                    <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0">
                      <ShoppingBag className="w-4 h-4 text-slate-900" />
                      <span className="tabular-nums">Order #{orderSeq}</span>
                    </div>
                  </header>

                  {/* Storefront Body */}
                  {completedResult && !gatewayOpen ? (
                    <div className="max-w-lg mx-auto px-5 py-12 text-center space-y-5">
                      <div
                        className={`w-14 h-14 mx-auto rounded-full flex items-center justify-center border ${
                          completedResult.invoice.status === 'PAID'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                            : 'bg-amber-50 border-amber-200 text-amber-700'
                        }`}
                      >
                        {completedResult.invoice.status === 'PAID' ? (
                          <CheckCircle2 className="w-7 h-7" />
                        ) : (
                          <Clock className="w-7 h-7" />
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <h3 className="text-xl font-semibold text-slate-900">
                          {completedResult.invoice.status === 'PAID'
                            ? `Order ${orderCode} Confirmed`
                            : `Order ${orderCode} Received — Verification Pending`}
                        </h3>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          {completedResult.invoice.status === 'PAID'
                            ? 'PayLedger ওয়েবহুকের মাধ্যমে আপনার ওয়েবসাইটে পেমেন্ট কনফার্ম হয়ে গেছে এবং কাস্টমার তার অর্ডার রিসিট দেখতে পাচ্ছে।'
                            : 'কাস্টমার TrxID ছাড়া সাবমিট করায় অর্ডারটি অ্যাডমিন রিভিউয়ের জন্য পেন্ডিং হিসেবে সেভ হয়েছে।'}
                        </p>
                      </div>

                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs space-y-2 text-left">
                        <div className="flex justify-between">
                          <span className="text-slate-500">Package</span>
                          <span className="font-medium text-slate-900">{selectedProduct.name}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-500">Amount</span>
                          <span className="font-mono font-semibold tabular-nums text-slate-900">
                            {formatMinor(selectedProduct.priceMinor, 'BDT')}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-500">Payment Method</span>
                          <span className="font-medium text-slate-900">
                            {completedResult.lastAttempt?.providerName || 'MFS / Bank'}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-500">Transaction ID</span>
                          <span className="font-mono font-medium text-slate-900 uppercase">
                            {completedResult.invoice.settledTxId ||
                              completedResult.lastAttempt?.submittedTxId ||
                              'Pending Manual Review'}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={handleResetOrder}
                        className="px-5 py-2.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer"
                      >
                        Test Another Order
                      </button>
                    </div>
                  ) : (
                    <div
                      className={`p-5 sm:p-8 mx-auto grid gap-8 ${
                        viewport === 'mobile'
                          ? 'grid-cols-1 max-w-md'
                          : 'grid-cols-1 lg:grid-cols-12 max-w-5xl'
                      }`}
                    >
                      {/* Left: Website Product & Billing Summary */}
                      <div className={viewport === 'mobile' ? 'space-y-5' : 'lg:col-span-7 space-y-6'}>
                        <div>
                          <p className="text-xs text-slate-500">
                            Step 1 of 1 · Express Digital Checkout
                          </p>
                          <h3 className="text-lg font-semibold text-slate-900 mt-1">
                            Select a Demo Item to Pay
                          </h3>
                        </div>

                        <div className="space-y-2.5">
                          {DEMO_PRODUCTS.map((item) => {
                            const active = item.id === selectedProductId;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => setSelectedProductId(item.id)}
                                className={`w-full text-left p-3.5 rounded-lg border transition-colors flex items-center justify-between gap-3 cursor-pointer ${
                                  active
                                    ? 'border-slate-900 bg-slate-50'
                                    : 'border-slate-200 bg-white hover:border-slate-300'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="text-sm font-semibold text-slate-900 truncate">
                                    {item.name}
                                  </div>
                                  <div className="text-xs text-slate-500 mt-0.5 truncate">
                                    {item.edition}
                                  </div>
                                </div>
                                <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 shrink-0">
                                  {formatMinor(item.priceMinor, 'BDT')}
                                </div>
                              </button>
                            );
                          })}
                        </div>

                        <div className="border-t border-slate-200 pt-4 space-y-2 text-xs">
                          <div className="font-semibold text-slate-900">Customer Billing Info</div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-slate-600">
                            <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-md">
                              <div className="text-[11px] text-slate-400">Name</div>
                              <div className="font-medium text-slate-800 mt-0.5">Tariqul Hasan</div>
                            </div>
                            <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-md">
                              <div className="text-[11px] text-slate-400">Mobile / Delivery</div>
                              <div className="font-mono text-slate-800 mt-0.5">+880 1712-345678</div>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Right: Payment Gateway Trigger Box */}
                      <div className={viewport === 'mobile' ? '' : 'lg:col-span-5'}>
                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
                          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                            <span className="text-xs font-medium text-slate-600">Order Total</span>
                            <span className="text-xl font-bold font-mono tabular-nums text-slate-900">
                              {formatMinor(selectedProduct.priceMinor, 'BDT')}
                            </span>
                          </div>

                          <div className="space-y-2">
                            <div className="text-xs font-medium text-slate-700">Payment Method</div>
                            <div className="bg-white border-2 border-slate-900 rounded-lg p-3.5 space-y-2.5">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="text-xs font-semibold text-slate-900">
                                    Mobile Money &amp; Bank Transfer
                                  </div>
                                  <div className="text-[11px] text-slate-500 mt-0.5">
                                    Pay via bKash, Nagad, Rocket, Upay or Bank
                                  </div>
                                </div>
                                <span className="w-4 h-4 rounded-full border-4 border-slate-900 shrink-0 mt-0.5" />
                              </div>

                              <div className="flex items-center gap-2 pt-1">
                                <img
                                  src="/assets/providers/bkash.png"
                                  alt="bKash"
                                  className="h-5 w-auto object-contain"
                                  referrerPolicy="no-referrer"
                                />
                                <img
                                  src="/assets/providers/nagad.png"
                                  alt="Nagad"
                                  className="h-5 w-auto object-contain"
                                  referrerPolicy="no-referrer"
                                />
                                <img
                                  src="/assets/providers/rocket.png"
                                  alt="Rocket"
                                  className="h-5 w-auto object-contain"
                                  referrerPolicy="no-referrer"
                                />
                                <img
                                  src="/assets/providers/upay.png"
                                  alt="Upay"
                                  className="h-5 w-auto object-contain"
                                  referrerPolicy="no-referrer"
                                />
                                <span className="text-[11px] text-slate-500 font-medium">+ Bank</span>
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={creatingLiveInvoice}
                            onClick={handleStartWebsiteCheckout}
                            className="w-full py-3 px-4 bg-[#E2136E] hover:bg-[#C60B5B] text-white text-xs font-bold uppercase tracking-wider rounded-lg transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
                          >
                            {creatingLiveInvoice
                              ? 'Opening Checkout...'
                              : `Pay ${formatMinor(selectedProduct.priceMinor, 'BDT')} Now`}
                          </button>

                          <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                            <span>
                              {useLiveMode
                                ? 'Live Mode: Real invoice & SMS verification'
                                : 'Click Pay Now to open the 5-step payment checkout'}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Storefront Footer */}
                <footer className="border-t border-slate-200 px-5 sm:px-8 py-3 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>© 2026 Dhroon Digital Store</span>
                  <span>Checkout powered by Dhroon PayLedger</span>
                </footer>
              </div>
            )}

            {/* Popup Overlay Mode: exact 5-step checkout modal over the merchant website */}
            {gatewayOpen && flowMode === 'popup' && (
              <div
                className="absolute inset-0 z-20 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
                role="dialog"
                aria-modal="true"
                aria-label="PayLedger Hosted Checkout"
              >
                <HostedCheckoutPage
                  embedded
                  invoiceRef={liveInvoiceRef || samplePayload.invoice.invoiceRef}
                  demoPayload={useLiveMode ? null : samplePayload}
                  demoUsedTxIds={usedDemoTxIds}
                  onDemoComplete={handleDemoComplete}
                  onExit={() => setGatewayOpen(false)}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* How Websites Connect — Simple Guide */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              সহজ ভাষায়: আপনার ওয়েবসাইটে কীভাবে পেমেন্ট কাজ করে?
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              কোনো ঝামেলা ছাড়াই ৩ ধাপে ওয়েবসাইট থেকে সরাসরি আপনার ফোনে পেমেন্ট ও অটো-ভেরিফিকেশন।
            </p>
          </div>
          <span className="text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1">
            ১টি TrxID শুধু ১ বারই ব্যবহার করা যায়
          </span>
        </div>
        <div className="p-5 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1.5">
            <div className="text-[11px] font-mono font-semibold text-slate-400">STEP 01</div>
            <div className="font-semibold text-slate-900">কাস্টমার অর্ডার করলে পেমেন্ট লিংক তৈরি হয়</div>
            <p className="text-slate-600 leading-relaxed">
              কাস্টমার আপনার ওয়েবসাইটে <span className="font-medium text-slate-800">Pay Now</span> বাটনে চাপলেই PayLedger তার জন্য একটি নিরাপদ পেমেন্ট পেজ খুলে দেয়।
            </p>
          </div>
          <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1.5">
            <div className="text-[11px] font-mono font-semibold text-slate-400">STEP 02</div>
            <div className="font-semibold text-slate-900">অনলাইন থাকা ফোনের নম্বর দেখায়</div>
            <p className="text-slate-600 leading-relaxed">
              আপনার যে Android ফোনটি এখন অনলাইন আছে, শুধু সেই ফোনের bKash / Nagad / Rocket / Upay নম্বরটিই কাস্টমারকে দেখানো হয়।
            </p>
          </div>
          <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1.5">
            <div className="text-[11px] font-mono font-semibold text-slate-400">STEP 03</div>
            <div className="font-semibold text-slate-900">SMS মিললেই ওয়েবসাইটে অর্ডার কনফার্ম</div>
            <p className="text-slate-600 leading-relaxed">
              কাস্টমার টাকা পাঠিয়ে TrxID দিলে ফোনের আসল SMS-এর সাথে মিলিয়ে ওয়েবসাইটের অর্ডার নিজে থেকেই <span className="font-medium text-emerald-700">Paid</span> হয়ে যায়।
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
