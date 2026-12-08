import React, { useEffect, useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import { apiFetch, formatMinor } from '../../lib/api';
import { FeedbackMessage, formatShortTime } from '../../lib/dashboardTypes';
import { StatusLabel } from '../common/StatusLabel';

interface InvoicesTabProps {
  token: string;
  selectedBusinessId?: string;
  businesses: Array<Record<string, unknown>>;
  providers: Array<Record<string, unknown>>;
  invoices: Array<Record<string, unknown>>;
  onOpenHostedCheckout: (invoiceRef: string) => void;
  onRefreshWorkspace: () => Promise<void>;
  onFeedback: (msg: FeedbackMessage | null) => void;
  onApiError: (err: unknown, fallback: string) => void;
}

export function InvoicesTab({
  token,
  selectedBusinessId,
  businesses,
  providers,
  invoices,
  onOpenHostedCheckout,
  onRefreshWorkspace,
  onFeedback,
  onApiError,
}: InvoicesTabProps) {
  const [invBizId, setInvBizId] = useState(() => selectedBusinessId || String(businesses[0]?.id || ''));
  const [invRef, setInvRef] = useState('');
  const [invAmountBdt, setInvAmountBdt] = useState('500');
  const [invProvider, setInvProvider] = useState('');
  const [invChannel, setInvChannel] = useState<'MFS_TRANSFER' | 'BANK_TRANSFER' | 'COD'>('MFS_TRANSFER');

  useEffect(() => {
    if (selectedBusinessId) {
      setInvBizId(selectedBusinessId);
      return;
    }
    const firstBizId = String(businesses[0]?.id || '');
    if (firstBizId) {
      setInvBizId((prev) => prev || firstBizId);
    }
  }, [selectedBusinessId, businesses]);

  async function handleCreateInvoice(e: React.FormEvent) {
    e.preventDefault();
    onFeedback(null);
    try {
      const minor = Math.round(Number(invAmountBdt) * 100);
      await apiFetch('/api/v1/admin/invoices', {
        method: 'POST',
        token,
        body: {
          businessId: invBizId,
          businessRef: invRef,
          expectedAmountMinor: minor,
          providerCode: invChannel === 'COD' || !invProvider ? undefined : invProvider,
          paymentChannel: invChannel,
        },
      });
      setInvRef('');
      onFeedback({ type: 'ok', text: 'Payment request created.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not create payment request');
    }
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCreateInvoice}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Create a New Payment Request</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Create an invoice for a customer order. The amount is locked on the server so nobody can tamper with it.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Shop / Business</label>
            <select
              required
              value={invBizId}
              onChange={(e) => setInvBizId(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="">Choose a shop</option>
              {businesses.map((b) => (
                <option key={String(b.id)} value={String(b.id)}>
                  {String(b.name)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Order Number</label>
            <input
              required
              value={invRef}
              onChange={(e) => setInvRef(e.target.value)}
              placeholder="e.g. ORD-1001"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Amount in Taka (BDT)</label>
            <input
              required
              type="number"
              min="1"
              step="0.01"
              value={invAmountBdt}
              onChange={(e) => setInvAmountBdt(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Payment Channel</label>
            <select
              value={invChannel}
              onChange={(e) => setInvChannel(e.target.value as 'MFS_TRANSFER' | 'BANK_TRANSFER' | 'COD')}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="MFS_TRANSFER">Mobile Money (bKash / Nagad / Rocket / Upay)</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="COD">Cash on Delivery</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Payment Provider</label>
            <select
              value={invProvider}
              disabled={invChannel === 'COD'}
              onChange={(e) => setInvProvider(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white disabled:bg-slate-100"
            >
              <option value="">Any Method (Customer Chooses at Checkout)</option>
              {providers.map((p) => (
                <option key={String(p.id)} value={String(p.code)}>
                  {String(p.name)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              className="w-full sm:w-auto px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Create Payment Request
            </button>
          </div>
        </div>
      </form>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">All Payment Requests</h3>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/50">
              <th className="py-2.5 px-4 font-medium">Request ID</th>
              <th className="py-2.5 px-4 font-medium">Order &amp; Shop</th>
              <th className="py-2.5 px-4 font-medium">Method</th>
              <th className="py-2.5 px-4 font-medium text-right">Amount</th>
              <th className="py-2.5 px-4 font-medium">Payment</th>
              <th className="py-2.5 px-4 font-medium">Status</th>
              <th className="py-2.5 px-4 font-medium">Expires</th>
              <th className="py-2.5 px-4 font-medium text-right">Checkout Page</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {invoices.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-500">
                  No payment requests yet. Create your first one above.
                </td>
              </tr>
            ) : (
              invoices.map((inv) => {
                const refStr = String(inv.invoice_ref);
                const fullCheckoutUrl =
                  typeof window !== 'undefined'
                    ? `${window.location.origin}/pay/${encodeURIComponent(refStr)}`
                    : `/pay/${encodeURIComponent(refStr)}`;
                return (
                  <tr key={String(inv.id)} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono font-medium text-slate-900">
                      {refStr}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">
                      {String(inv.business_ref)} · {String(inv.business_name)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {inv.provider_code ? String(inv.provider_code) : 'Customer Choice'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium">
                      {formatMinor(Number(inv.expected_amount_minor), String(inv.currency))}
                    </td>
                    <td className="py-2.5 px-4">
                      <StatusLabel status={String(inv.payment_status || 'PENDING_VERIFICATION')} />
                    </td>
                    <td className="py-2.5 px-4">
                      <StatusLabel status={String(inv.status)} />
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {formatShortTime(inv.expires_at)}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenHostedCheckout(refStr)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Pay Page</span>
                        </button>
                        <button
                          type="button"
                          title="Copy checkout link"
                          onClick={() => {
                            if (navigator.clipboard?.writeText) {
                              navigator.clipboard.writeText(fullCheckoutUrl).catch(() => {});
                            }
                            onFeedback({
                              type: 'ok',
                              text: `Checkout link copied: ${fullCheckoutUrl}`,
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer whitespace-nowrap"
                        >
                          <Copy className="w-3 h-3" />
                          <span>Copy</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
