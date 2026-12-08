import React, { useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { apiFetch, formatMinor } from '../../lib/api';
import { FeedbackMessage } from '../../lib/dashboardTypes';
import { StatusLabel } from '../common/StatusLabel';

interface VerificationsTabProps {
  token: string;
  pendingVerifications: Array<Record<string, unknown>>;
  onRefreshWorkspace: () => Promise<void>;
  onFeedback: (msg: FeedbackMessage | null) => void;
  onApiError: (err: unknown, fallback: string) => void;
}

export function VerificationsTab({
  token,
  pendingVerifications,
  onRefreshWorkspace,
  onFeedback,
  onApiError,
}: VerificationsTabProps) {
  const [reviewReasons, setReviewReasons] = useState<Record<string, string>>({});

  async function handleReviewAttempt(attemptId: string, action: 'confirm' | 'reject', transactionId?: string) {
    onFeedback(null);
    const reason =
      reviewReasons[attemptId]?.trim() ||
      (action === 'confirm' ? 'Confirmed after checking payment statement' : 'Rejected by reviewer');
    try {
      await apiFetch(`/api/v1/admin/verifications/${attemptId}/${action}`, {
        method: 'POST',
        token,
        body: { reason, transactionId: transactionId || undefined },
      });
      onFeedback({
        type: 'ok',
        text: action === 'confirm' ? 'Payment marked as paid.' : 'Payment rejected.',
      });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Action failed');
    }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200">
        <h2 className="text-sm font-semibold text-slate-900">Payments Waiting for Your Review</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Check these payments manually in your bKash, Nagad, or bank app before clicking Confirm Paid.
        </p>
      </div>
      {pendingVerifications.length === 0 ? (
        <div className="p-10 text-center space-y-2">
          <div className="text-sm font-medium text-slate-700">All caught up!</div>
          <p className="text-xs text-slate-500">
            There are no payments waiting for manual review right now.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200">
          {pendingVerifications.map((item) => {
            const id = String(item.id);
            const candidates = (item.candidateTransactions as Array<Record<string, unknown>>) || [];
            return (
              <div key={id} className="p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-slate-900 font-mono tabular-nums">
                        {formatMinor(Number(item.expected_amount_minor), String(item.currency))}
                      </span>
                      <span className="text-xs text-slate-400">·</span>
                      <span className="text-xs font-mono font-medium text-slate-700">
                        {String(item.invoice_ref)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600 mt-1 space-x-2">
                      <span>{String(item.business_name)}</span>
                      <span>·</span>
                      <span>{String(item.provider_name)}</span>
                      <span>·</span>
                      <span>Customer number: <strong className="font-mono">{String(item.sender_number)}</strong></span>
                      <span>·</span>
                      <span>
                        {item.submitted_tx_id
                          ? `TxID: ${String(item.submitted_tx_id)}`
                          : 'Customer did not enter a TxID'}
                      </span>
                    </div>
                  </div>
                  <StatusLabel status={String(item.invoice_status)} />
                </div>

                {candidates.length > 0 && (
                  <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2">
                    <div className="font-medium text-slate-900">
                      Possible matching SMS found on your phone ({candidates.length}):
                    </div>
                    <div className="space-y-2">
                      {candidates.map((tx) => (
                        <div
                          key={String(tx.id)}
                          className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200 first:border-t-0 first:pt-0"
                        >
                          <span className="font-mono">
                            TxID {String(tx.external_tx_id)} · From {String(tx.sender_number)} ·{' '}
                            {formatMinor(Number(tx.amount_minor))}
                          </span>
                          <button
                            onClick={() => handleReviewAttempt(id, 'confirm', String(tx.id))}
                            className="text-emerald-700 hover:underline font-medium cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Match & Confirm Paid
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="text"
                    placeholder="Write a short note (e.g. Checked in bKash app)"
                    value={reviewReasons[id] || ''}
                    onChange={(e) => setReviewReasons((prev) => ({ ...prev, [id]: e.target.value }))}
                    className="flex-1 min-w-56 px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                  <button
                    onClick={() => handleReviewAttempt(id, 'confirm')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Confirm Paid</span>
                  </button>
                  <button
                    onClick={() => handleReviewAttempt(id, 'reject')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Reject</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
