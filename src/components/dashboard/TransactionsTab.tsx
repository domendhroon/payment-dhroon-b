import React, { useState } from 'react';
import { apiFetch, formatMinor } from '../../lib/api';
import { formatShortTime, NavTab } from '../../lib/dashboardTypes';
import { StatusLabel } from '../common/StatusLabel';

interface TransactionsTabProps {
  token: string;
  transactions: Array<Record<string, unknown>>;
  smsEvents: Array<Record<string, unknown>>;
  onSelectTab: (tab: NavTab) => void;
  onApiError: (err: unknown, fallback: string) => void;
}

export function TransactionsTab({
  token,
  transactions,
  smsEvents,
  onSelectTab,
  onApiError,
}: TransactionsTabProps) {
  const [smsTestSender, setSmsTestSender] = useState('bKash');
  const [smsTestBody, setSmsTestBody] = useState(
    'You have received Tk 500.00 from 01711223344. Fee Tk 0.00. TrxID BK882299AA'
  );
  const [smsTestResult, setSmsTestResult] = useState<Record<string, unknown> | null>(null);

  async function handleTestSmsParse(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiFetch<{ parsed: Record<string, unknown> }>('/api/v1/admin/providers/test-parse', {
        method: 'POST',
        token,
        body: { senderAddress: smsTestSender, body: smsTestBody },
      });
      setSmsTestResult(res.parsed);
    } catch (err) {
      onApiError(err, 'Could not read SMS message');
    }
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleTestSmsParse}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Test SMS Message Reader</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Paste a sample bKash, Nagad, or bank SMS to verify that PayLedger extracts the amount, sender, and TxID correctly.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">SMS Sender</label>
            <input
              value={smsTestSender}
              onChange={(e) => setSmsTestSender(e.target.value)}
              placeholder="e.g. bKash or NAGAD"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">SMS Text</label>
            <input
              value={smsTestBody}
              onChange={(e) => setSmsTestBody(e.target.value)}
              placeholder="Paste SMS message here"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              className="w-full md:w-auto px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Test SMS Reader
            </button>
          </div>
        </div>

        {smsTestResult && (
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
            <div>
              <div className="text-slate-500">Recognized</div>
              <div className={`mt-1 font-medium ${smsTestResult.matched ? 'text-emerald-700' : 'text-red-700'}`}>
                {smsTestResult.matched ? 'Yes, Matched' : 'Not Matched'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Provider</div>
              <div className="mt-1 font-medium text-slate-900">
                {smsTestResult.providerCode ? String(smsTestResult.providerCode) : '-'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Direction</div>
              <div className="mt-1">
                <StatusLabel status={String(smsTestResult.txDirection || 'UNKNOWN')} />
              </div>
            </div>
            <div>
              <div className="text-slate-500">Amount</div>
              <div className="mt-1 font-mono tabular-nums font-medium text-slate-900">
                {smsTestResult.amountMinor != null
                  ? formatMinor(Number(smsTestResult.amountMinor), String(smsTestResult.currency || 'BDT'))
                  : '-'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Sender Number</div>
              <div className="mt-1 font-mono text-slate-900">
                {smsTestResult.senderNumber ? String(smsTestResult.senderNumber) : '-'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">TxID</div>
              <div className="mt-1 font-mono font-medium text-slate-900">
                {smsTestResult.externalTxId ? String(smsTestResult.externalTxId) : '-'}
              </div>
            </div>
          </div>
        )}
      </form>

      {transactions.length === 0 && smsEvents.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900">
          <div>
            <span className="font-semibold">
              {smsEvents.length} SMS event(s) synced from your Android phone
            </span>{' '}
            — check the Synced Android SMS Logs below to see if any message needs a Verified Receiving Number in Shops &amp; Numbers or did not match a payment format.
          </div>
          <button
            type="button"
            onClick={() => onSelectTab('tenants')}
            className="px-3 py-1.5 font-medium bg-white border border-amber-300 rounded-lg hover:bg-amber-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Check Shops &amp; Numbers
          </button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Received Payment Messages &amp; Transactions</h3>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/50">
              <th className="py-2.5 px-4 font-medium">Transaction ID</th>
              <th className="py-2.5 px-4 font-medium">Method &amp; Receiving Number</th>
              <th className="py-2.5 px-4 font-medium">Customer Number</th>
              <th className="py-2.5 px-4 font-medium text-right">Amount</th>
              <th className="py-2.5 px-4 font-medium">Type</th>
              <th className="py-2.5 px-4 font-medium">Match Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {transactions.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">
                  No matched payment transactions yet. Parsed incoming SMS messages with an active receiving number will appear here.
                </td>
              </tr>
            ) : (
              transactions.map((tx) => (
                <tr key={String(tx.id)} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono font-medium text-slate-900">
                    {String(tx.external_tx_id || tx.id)}
                  </td>
                  <td className="py-2.5 px-4 text-slate-700">
                    {String(tx.provider_code)} · {String(tx.receiving_account_number)}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-600">
                    {String(tx.sender_number || '-')}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium">
                    {formatMinor(Number(tx.amount_minor), String(tx.currency))}
                  </td>
                  <td className="py-2.5 px-4">
                    <StatusLabel status={String(tx.tx_status)} />
                  </td>
                  <td className="py-2.5 px-4">
                    <StatusLabel status={String(tx.verification_status)} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Synced Android SMS Logs</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Every raw SMS received from paired Android phones, including unrecognized messages or missing receiving numbers.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">{smsEvents.length} recent</span>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/50">
              <th className="py-2.5 px-4 font-medium">Received</th>
              <th className="py-2.5 px-4 font-medium">Phone &amp; Shop</th>
              <th className="py-2.5 px-4 font-medium">Sender</th>
              <th className="py-2.5 px-4 font-medium">Message &amp; Details</th>
              <th className="py-2.5 px-4 font-medium">Status</th>
              <th className="py-2.5 px-4 font-medium text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {smsEvents.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">
                  No raw SMS events synced from any Android phone yet.
                </td>
              </tr>
            ) : (
              smsEvents.map((ev) => {
                const parsed = (ev.parsed as Record<string, unknown> | null) || null;
                const errNote = parsed?.error ? String(parsed.error) : null;
                const summaryBits: string[] = [];
                if (parsed?.providerCode) summaryBits.push(String(parsed.providerCode));
                if (parsed?.amountMinor != null) {
                  summaryBits.push(
                    formatMinor(Number(parsed.amountMinor), String(parsed.currency || 'BDT'))
                  );
                }
                if (parsed?.externalTxId) summaryBits.push(`TxID ${String(parsed.externalTxId)}`);
                return (
                  <tr key={String(ev.id)} className="hover:bg-slate-50 align-top">
                    <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {formatShortTime(ev.received_at || ev.ingested_at)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">
                      <div className="font-medium text-slate-900">{String(ev.device_name || '-')}</div>
                      <div className="text-slate-500">{String(ev.business_name || '-')}</div>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                      {String(ev.sender_address || '-')}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 max-w-md">
                      <div className="font-mono text-slate-800 break-words">
                        {ev.sms_preview ? String(ev.sms_preview) : '-'}
                      </div>
                      {summaryBits.length > 0 && (
                        <div className="mt-1 text-slate-500">{summaryBits.join(' · ')}</div>
                      )}
                      {errNote && <div className="mt-1 font-medium text-red-700">{errNote}</div>}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <StatusLabel status={String(ev.status)} />
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {Boolean(ev.sms_preview) && !String(ev.sms_preview).startsWith('[Redacted') && (
                        <button
                          type="button"
                          onClick={() => {
                            setSmsTestSender(String(ev.sender_address || ''));
                            setSmsTestBody(String(ev.sms_preview || ''));
                            setSmsTestResult(null);
                          }}
                          className="text-slate-700 font-medium hover:underline cursor-pointer"
                        >
                          Load in Reader
                        </button>
                      )}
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
