import React from 'react';
import { apiFetch } from '../../lib/api';
import { FeedbackMessage, formatShortTime, humanizeStatus } from '../../lib/dashboardTypes';
import { StatusLabel } from '../common/StatusLabel';

interface SecurityTabProps {
  token: string;
  alerts: Array<Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
  onRefreshWorkspace: () => Promise<void>;
  onFeedback: (msg: FeedbackMessage | null) => void;
  onApiError: (err: unknown, fallback: string) => void;
}

export function SecurityTab({
  token,
  alerts,
  auditLogs,
  onRefreshWorkspace,
  onFeedback,
  onApiError,
}: SecurityTabProps) {
  async function handleResolveAlert(alertId: string) {
    try {
      await apiFetch(`/api/v1/admin/security/alerts/${alertId}/resolve`, { method: 'POST', token });
      onFeedback({ type: 'ok', text: 'Alert marked as resolved.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not resolve alert');
    }
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Security &amp; Offline Alerts</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Warnings appear here if a phone goes offline too long or a suspicious payment is detected.
          </p>
        </div>
        {alerts.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No active or past alerts. Everything looks normal.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {alerts.map((al) => (
              <div key={String(al.id)} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div>
                  <div className="font-medium text-slate-900 flex flex-wrap items-center gap-2">
                    <StatusLabel status={String(al.severity)} />
                    <span>·</span>
                    <span>{String(al.title)}</span>
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    {humanizeStatus(String(al.alert_type))} · {formatShortTime(al.created_at)}
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <StatusLabel status={String(al.status)} />
                  {al.status !== 'RESOLVED' && (
                    <button
                      onClick={() => handleResolveAlert(String(al.id))}
                      className="px-3 py-1 border border-slate-200 rounded-lg hover:bg-slate-50 font-medium cursor-pointer whitespace-nowrap"
                    >
                      Mark Resolved
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Activity History</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Permanent log of logins, payment approvals, and configuration changes.
          </p>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/50">
              <th className="py-2.5 px-4 font-medium">Time</th>
              <th className="py-2.5 px-4 font-medium">Performed By</th>
              <th className="py-2.5 px-4 font-medium">Action</th>
              <th className="py-2.5 px-4 font-medium">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {auditLogs.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-8 text-center text-slate-500">
                  No activity recorded yet.
                </td>
              </tr>
            ) : (
              auditLogs.map((log) => (
                <tr key={String(log.id)} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                    {formatShortTime(log.created_at)}
                  </td>
                  <td className="py-2.5 px-4 text-slate-700">
                    {humanizeStatus(String(log.actor_type))}{' '}
                    {log.actor_id ? (
                      <span className="font-mono text-slate-400">({String(log.actor_id).slice(0, 10)})</span>
                    ) : (
                      ''
                    )}
                  </td>
                  <td className="py-2.5 px-4 font-medium text-slate-900">
                    {humanizeStatus(String(log.action))}
                  </td>
                  <td className="py-2.5 px-4 text-slate-600">
                    {humanizeStatus(String(log.resource_type))}
                    {log.resource_id ? (
                      <span className="font-mono text-slate-400"> · {String(log.resource_id)}</span>
                    ) : (
                      ''
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
