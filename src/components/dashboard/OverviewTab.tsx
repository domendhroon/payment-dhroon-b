import React from 'react';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import { formatMinor } from '../../lib/api';
import { DashboardStats, NavTab } from '../../lib/dashboardTypes';

interface OverviewTabProps {
  stats: DashboardStats | null;
  businesses: Array<Record<string, unknown>>;
  accounts: Array<Record<string, unknown>>;
  providers: Array<Record<string, unknown>>;
  reconciliation: Array<Record<string, unknown>>;
  pendingCount: number;
  totalPhonesCount: number;
  onlinePhonesCount: number;
  offlinePhonesCount: number;
  pendingPhonesCount: number;
  revokedPhonesCount: number;
  onSelectTab: (tab: NavTab) => void;
}

export function OverviewTab({
  stats,
  businesses,
  accounts,
  providers,
  reconciliation,
  pendingCount,
  totalPhonesCount,
  onlinePhonesCount,
  offlinePhonesCount,
  pendingPhonesCount,
  revokedPhonesCount,
  onSelectTab,
}: OverviewTabProps) {
  const step1Done = businesses.length > 0 && accounts.length > 0;
  const step2Done = (stats?.devices.active_devices || 0) > 0;
  const step3Done = (stats?.invoices.total_invoices || 0) > 0;
  const step4Done = (stats?.invoices.paid_invoices || 0) > 0 && pendingCount === 0;

  const setupSteps = [
    {
      step: 1,
      title: 'Add shop & receiving number',
      desc: 'Add your business and the bKash, Nagad, or bank number where customers pay.',
      done: step1Done,
      cta: accounts.length === 0 ? 'Add Number' : 'Manage',
      target: 'tenants' as NavTab,
    },
    {
      step: 2,
      title: 'Connect an Android phone',
      desc: 'Pair an Android phone so incoming payment SMS messages are read automatically.',
      done: step2Done,
      cta: step2Done ? 'View Phones' : 'Connect Phone',
      target: 'devices' as NavTab,
    },
    {
      step: 3,
      title: 'Create a payment request',
      desc: 'Issue an invoice for an order with the exact Taka amount.',
      done: step3Done,
      cta: 'Create Request',
      target: 'invoices' as NavTab,
    },
    {
      step: 4,
      title: 'Confirm pending payments',
      desc: 'Approve any payment submitted without a TxID or flagged for review.',
      done: step4Done,
      cta: pendingCount > 0 ? `Review (${pendingCount})` : 'Open Queue',
      target: 'verifications' as NavTab,
    },
  ];

  const completedStepsCount = setupSteps.filter((s) => s.done).length;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-slate-500">Total Collected</div>
            <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {formatMinor(stats?.invoices.paid_volume_minor)}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              {stats?.invoices.paid_invoices || 0} of {stats?.invoices.total_invoices || 0} requests paid
            </div>
          </div>
          <button
            onClick={() => onSelectTab('invoices')}
            className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <span>View requests</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-slate-500">Waiting for Your Review</div>
            <div className="mt-2 text-2xl font-semibold text-amber-700 font-mono tabular-nums">
              {stats?.invoices.manual_pending_invoices || 0}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              {stats?.invoices.awaiting_invoices || 0} waiting for customer payment
            </div>
          </div>
          <button
            onClick={() => onSelectTab('verifications')}
            className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-amber-800 hover:text-amber-900 cursor-pointer whitespace-nowrap"
          >
            <span>Review payments</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-slate-500">Added Android Phones</div>
            <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {totalPhonesCount}{' '}
              <span className="text-xs font-normal text-slate-500">
                ({onlinePhonesCount} online)
              </span>
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              {offlinePhonesCount} offline · {pendingPhonesCount} pending · {revokedPhonesCount} disabled
            </div>
          </div>
          <button
            onClick={() => onSelectTab('devices')}
            className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <span>View added phones</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="text-xs font-medium text-slate-500">Active Alerts</div>
            <div className="mt-2 text-2xl font-semibold text-red-700 font-mono tabular-nums">
              {stats?.alerts.open_alerts || 0}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">
              {stats?.transactions.flagged_count || 0} flagged messages
            </div>
          </div>
          <button
            onClick={() => onSelectTab('security')}
            className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <span>Check alerts</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">How PayLedger Works — Quick Setup</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Follow these 4 simple steps to start collecting and matching payments automatically.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {completedStepsCount} of 4 done
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-slate-200">
          {setupSteps.map((s) => (
            <div key={s.step} className="p-5 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-medium text-slate-400">STEP {s.step}</span>
                  {s.done ? (
                    <span className="text-xs font-medium text-emerald-700 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Done
                    </span>
                  ) : (
                    <span className="text-xs text-slate-500">To do</span>
                  )}
                </div>
                <h3 className="mt-2 text-sm font-semibold text-slate-900">{s.title}</h3>
                <p className="mt-1 text-xs text-slate-500 leading-relaxed">{s.desc}</p>
              </div>
              <button
                type="button"
                onClick={() => onSelectTab(s.target)}
                className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{s.cta}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Payments by Provider</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Summary of SMS payments received and matched per mobile wallet or bank.
            </p>
          </div>
          <span className="text-xs text-slate-500 whitespace-nowrap">
            {providers.filter((p) => p.is_active).length} active methods
          </span>
        </div>
        {reconciliation.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No payments received yet. Once your Android phone forwards an SMS or you create a payment request, totals will appear here.
          </div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/50">
                <th className="py-2.5 px-5 font-medium">Payment Method</th>
                <th className="py-2.5 px-5 font-medium text-right">Messages Received</th>
                <th className="py-2.5 px-5 font-medium text-right">Matched & Paid</th>
                <th className="py-2.5 px-5 font-medium text-right">Total Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {reconciliation.map((row) => (
                <tr key={String(row.provider_code)} className="hover:bg-slate-50">
                  <td className="py-2.5 px-5 font-medium text-slate-900">
                    {String(row.provider_name)}{' '}
                    <span className="text-xs font-mono text-slate-500">({String(row.provider_code)})</span>
                  </td>
                  <td className="py-2.5 px-5 text-right font-mono tabular-nums">
                    {Number(row.tx_count)}
                  </td>
                  <td className="py-2.5 px-5 text-right font-mono tabular-nums">
                    {Number(row.settled_count)}
                  </td>
                  <td className="py-2.5 px-5 text-right font-mono tabular-nums font-medium">
                    {formatMinor(Number(row.total_amount_minor))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
