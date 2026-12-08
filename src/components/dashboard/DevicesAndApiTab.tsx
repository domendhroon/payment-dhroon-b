import React, { useEffect, useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, KeyRound, Smartphone } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  FeedbackMessage,
  formatDuration,
  formatShortTime,
  NavTab,
} from '../../lib/dashboardTypes';
import { StatusLabel } from '../common/StatusLabel';
import { DocSection, IntegrationDocsPanel } from '../docs/IntegrationDocsPanel';

interface DevicesAndApiTabProps {
  token: string;
  selectedBusinessId?: string;
  businesses: Array<Record<string, unknown>>;
  accounts: Array<Record<string, unknown>>;
  devices: Array<Record<string, unknown>>;
  pairingTokens: Array<Record<string, unknown>>;
  integrations: Array<Record<string, unknown>>;
  deliveries: Array<Record<string, unknown>>;
  totalPhonesCount: number;
  onlinePhonesCount: number;
  offlinePhonesCount: number;
  pendingPhonesCount: number;
  revokedPhonesCount: number;
  issuedPairingToken: string | null;
  issuedIntegrationCreds: { apiKey: string; webhookSecret: string } | null;
  onIssuedPairingToken: (tok: string | null) => void;
  onIssuedIntegrationCreds: (creds: { apiKey: string; webhookSecret: string } | null) => void;
  onOpenApiModal: () => void;
  onSelectTab: (tab: NavTab) => void;
  onRefreshWorkspace: () => Promise<void>;
  onFeedback: (msg: FeedbackMessage | null) => void;
  onApiError: (err: unknown, fallback: string) => void;
}

export function DevicesAndApiTab({
  token,
  selectedBusinessId,
  businesses,
  accounts,
  devices,
  pairingTokens,
  integrations,
  deliveries,
  totalPhonesCount,
  onlinePhonesCount,
  offlinePhonesCount,
  pendingPhonesCount,
  revokedPhonesCount,
  issuedPairingToken,
  issuedIntegrationCreds,
  onIssuedPairingToken,
  onIssuedIntegrationCreds,
  onOpenApiModal,
  onSelectTab,
  onRefreshWorkspace,
  onFeedback,
  onApiError,
}: DevicesAndApiTabProps) {
  const [pairBizId, setPairBizId] = useState(() => selectedBusinessId || String(businesses[0]?.id || ''));
  const [pairLabel, setPairLabel] = useState('');
  const [confirmDeleteDeviceId, setConfirmDeleteDeviceId] = useState<string | null>(null);
  const [deletingDeviceId, setDeletingDeviceId] = useState<string | null>(null);

  const [intBizId, setIntBizId] = useState(() => selectedBusinessId || String(businesses[0]?.id || ''));
  const [intName, setIntName] = useState('');
  const [intWebhookUrl, setIntWebhookUrl] = useState('');

  const [activeDoc, setActiveDoc] = useState<DocSection>('external');
  const [showDeveloperDocs, setShowDeveloperDocs] = useState(true);

  useEffect(() => {
    if (selectedBusinessId) {
      setPairBizId(selectedBusinessId);
      setIntBizId(selectedBusinessId);
      return;
    }
    const firstBizId = String(businesses[0]?.id || '');
    if (firstBizId) {
      setPairBizId((prev) => prev || firstBizId);
      setIntBizId((prev) => prev || firstBizId);
    }
  }, [selectedBusinessId, businesses]);

  function openIntegrationDocs(doc: DocSection) {
    setActiveDoc(doc);
    setShowDeveloperDocs(true);
    requestAnimationFrame(() => {
      document.getElementById('developer-integration-docs')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
  }

  async function handleIssuePairingToken(e: React.FormEvent) {
    e.preventDefault();
    onFeedback(null);
    try {
      const res = await apiFetch<{ pairingToken: string }>('/api/v1/admin/devices/pairing-token', {
        method: 'POST',
        token,
        body: { businessId: pairBizId, label: pairLabel },
      });
      onIssuedPairingToken(res.pairingToken);
      setPairLabel('');
      onFeedback({ type: 'ok', text: 'Pairing code created. It stays valid until you delete it.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not create pairing code');
    }
  }

  async function handleDeletePairingToken(tokenId: string) {
    onFeedback(null);
    try {
      await apiFetch(`/api/v1/admin/devices/pairing-tokens/${tokenId}`, {
        method: 'DELETE',
        token,
      });
      onFeedback({ type: 'ok', text: 'Pairing code deleted.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not delete pairing code');
    }
  }

  async function handleDeviceAction(deviceId: string, action: 'approve' | 'revoke') {
    onFeedback(null);
    try {
      await apiFetch(`/api/v1/admin/devices/${deviceId}/${action}`, {
        method: 'POST',
        token,
        body: action === 'revoke' ? { reason: 'Disabled from dashboard' } : {},
      });
      onFeedback({ type: 'ok', text: action === 'approve' ? 'Phone approved and active.' : 'Phone disabled.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not update phone');
    }
  }

  async function handleDeleteDevice(deviceId: string) {
    onFeedback(null);
    setDeletingDeviceId(deviceId);
    try {
      await apiFetch(`/api/v1/admin/devices/${encodeURIComponent(deviceId)}`, {
        method: 'DELETE',
        token,
      });
      setConfirmDeleteDeviceId(null);
      onFeedback({ type: 'ok', text: 'Android phone deleted.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not delete phone');
    } finally {
      setDeletingDeviceId(null);
    }
  }

  async function handleCheckOfflineDevices() {
    onFeedback(null);
    try {
      const res = await apiFetch<{ offlineAlertsTriggered: Array<Record<string, unknown>> }>(
        '/api/v1/admin/devices/check-offline',
        { method: 'POST', token }
      );
      onFeedback({
        type: 'ok',
        text: `Phone check finished: ${res.offlineAlertsTriggered.length} offline alert(s) found.`,
      });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Offline check failed');
    }
  }

  async function handleUpdateOfflineThreshold(deviceId: string, offlineThresholdSec: number) {
    onFeedback(null);
    try {
      await apiFetch(`/api/v1/admin/devices/${deviceId}`, {
        method: 'PATCH',
        token,
        body: { offlineThresholdSec },
      });
      onFeedback({ type: 'ok', text: `Offline alert limit updated to ${formatDuration(offlineThresholdSec)}.` });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not update limit');
    }
  }

  async function handleCreateIntegration(e: React.FormEvent) {
    e.preventDefault();
    onFeedback(null);
    try {
      const res = await apiFetch<{ apiKey: string; webhookSecret: string }>('/api/v1/admin/integrations', {
        method: 'POST',
        token,
        body: {
          businessId: intBizId,
          name: intName,
          webhookUrl: intWebhookUrl.trim() || null,
        },
      });
      onIssuedIntegrationCreds({ apiKey: res.apiKey, webhookSecret: res.webhookSecret });
      setIntName('');
      setIntWebhookUrl('');
      onFeedback({ type: 'ok', text: 'API connection created. Copy and save the API key now.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not create API connection');
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Total Phones Added</div>
          <div className="mt-1.5 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {totalPhonesCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Online Now</div>
          <div className="mt-1.5 text-2xl font-semibold text-emerald-700 font-mono tabular-nums">
            {onlinePhonesCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Offline</div>
          <div className="mt-1.5 text-2xl font-semibold text-red-700 font-mono tabular-nums">
            {offlinePhonesCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Pending / Disabled</div>
          <div className="mt-1.5 text-sm font-semibold text-slate-900 font-mono tabular-nums pt-1">
            {pendingPhonesCount} pending · {revokedPhonesCount} disabled
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleIssuePairingToken}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Smartphone className="w-4 h-4" />
                <span>Pair an Android Phone</span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Create a pairing code to link an Android SMS reader phone. It stays valid until you delete it.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openIntegrationDocs('android')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Pairing Docs</span>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select
              required
              value={pairBizId}
              onChange={(e) => setPairBizId(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="">Choose a shop</option>
              {businesses.map((b) => (
                <option key={String(b.id)} value={String(b.id)}>
                  {String(b.name)}
                </option>
              ))}
            </select>
            <input
              required
              value={pairLabel}
              onChange={(e) => setPairLabel(e.target.value)}
              placeholder="Phone nickname (e.g. Counter Phone)"
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Create Code
            </button>
          </div>
          {issuedPairingToken && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg p-3 break-all">
              <span>Pairing Code (valid until deleted): {issuedPairingToken}</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(issuedPairingToken);
                  onFeedback({ type: 'ok', text: 'Pairing code copied.' });
                }}
                className="px-2.5 py-1 font-sans text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 shrink-0 cursor-pointer"
              >
                Copy
              </button>
            </div>
          )}
          {pairingTokens.length > 0 && (
            <div className="pt-2 border-t border-slate-100 space-y-2">
              <div className="text-xs font-medium text-slate-700">Active Pairing Codes</div>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                {pairingTokens.map((pt) => (
                  <div
                    key={String(pt.id)}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs bg-slate-50/50"
                  >
                    <div className="space-x-2">
                      <span className="font-medium text-slate-900">{String(pt.label)}</span>
                      <span className="text-slate-500">({String(pt.business_name)})</span>
                      <span className="text-slate-500">
                        {pt.used_at
                          ? `• Used${pt.used_by_device_name ? ` by ${String(pt.used_by_device_name)}` : ''}`
                          : '• Valid until deleted'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeletePairingToken(String(pt.id))}
                      className="text-red-700 font-medium hover:underline shrink-0 cursor-pointer"
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </form>

        <form
          onSubmit={handleCreateIntegration}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <KeyRound className="w-4 h-4" />
                <span>Connect Website or App (API)</span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Create an API key and webhook secret so your store receives automatic payment updates.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openIntegrationDocs('external')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Website Guide</span>
              </button>
              <button
                type="button"
                onClick={onOpenApiModal}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>API Modal</span>
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select
              required
              value={intBizId}
              onChange={(e) => setIntBizId(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="">Choose a shop</option>
              {businesses.map((b) => (
                <option key={String(b.id)} value={String(b.id)}>
                  {String(b.name)}
                </option>
              ))}
            </select>
            <input
              required
              value={intName}
              onChange={(e) => setIntName(e.target.value)}
              placeholder="Website name (e.g. Online Store)"
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
            <input
              value={intWebhookUrl}
              onChange={(e) => setIntWebhookUrl(e.target.value)}
              placeholder="https://yoursite.com/webhook"
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Create API Key
          </button>
          {issuedIntegrationCreds && (
            <div className="text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1 break-all">
              <div>API Key: {issuedIntegrationCreds.apiKey}</div>
              <div>Webhook Secret: {issuedIntegrationCreds.webhookSecret}</div>
            </div>
          )}
        </form>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Paired Android Phones ({totalPhonesCount})
            </h3>
            <p className="text-xs text-slate-500">
              All phones you have paired, their live Online/Offline status, and which receiving numbers are linked to each phone.
            </p>
          </div>
          <button
            type="button"
            onClick={handleCheckOfflineDevices}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Check Offline Phones
          </button>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/50">
              <th className="py-2.5 px-4 font-medium">Phone</th>
              <th className="py-2.5 px-4 font-medium">Shop</th>
              <th className="py-2.5 px-4 font-medium">Approval</th>
              <th className="py-2.5 px-4 font-medium">Connection</th>
              <th className="py-2.5 px-4 font-medium">Linked Numbers</th>
              <th className="py-2.5 px-4 font-medium text-right">Synced SMS</th>
              <th className="py-2.5 px-4 font-medium text-right">Waiting SMS</th>
              <th className="py-2.5 px-4 font-medium">Last Active</th>
              <th className="py-2.5 px-4 font-medium">Alert If Offline</th>
              <th className="py-2.5 px-4 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {devices.length === 0 ? (
              <tr>
                <td colSpan={10} className="py-8 text-center text-slate-500">
                  No Android phones connected yet. Issue a pairing code above to connect one.
                </td>
              </tr>
            ) : (
              devices.map((d) => {
                const rel = (d.reliability as Record<string, unknown> | undefined) || {};
                const isOnline = Boolean(rel.isOnline);
                const offlineSec = Number(rel.offlineDurationSec ?? 0);
                const syncedCnt = Number(d.synced_sms_count ?? 0);
                const pendingCnt = Number(d.pending_event_count ?? rel.pendingEventCount ?? 0);
                const thresholdSec = Number(d.offline_threshold_sec ?? rel.offlineThresholdSec ?? 300);
                const syncIso = d.last_successful_sync_at || d.last_heartbeat_at;
                const linkedAccounts = accounts.filter(
                  (acc) => String(acc.device_id || '') === String(d.id)
                );
                return (
                  <tr key={String(d.id)} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-medium">
                      {String(d.device_name)}{' '}
                      <span className="font-mono text-slate-400">({String(d.device_uid)})</span>
                    </td>
                    <td className="py-2.5 px-4">{String(d.business_name)}</td>
                    <td className="py-2.5 px-4">
                      <StatusLabel status={String(d.status)} />
                    </td>
                    <td className="py-2.5 px-4">
                      {d.status === 'ACTIVE' ? (
                        <span className="inline-flex items-center gap-1.5">
                          <StatusLabel status={isOnline ? 'ONLINE' : 'OFFLINE'} />
                          {!isOnline && (
                            <span className="font-mono tabular-nums text-slate-500">
                              ({formatDuration(offlineSec)})
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {linkedAccounts.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => onSelectTab('tenants')}
                          className="text-slate-400 hover:text-slate-700 underline cursor-pointer"
                        >
                          None linked
                        </button>
                      ) : (
                        <div className="space-y-0.5">
                          {linkedAccounts.map((acc) => (
                            <div key={String(acc.id)} className="font-mono text-[11px] text-slate-700 whitespace-nowrap">
                              {String(acc.provider_name)} · {String(acc.account_number)}
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {syncedCnt > 0 ? (
                        <button
                          type="button"
                          onClick={() => onSelectTab('transactions')}
                          className="text-slate-900 font-medium underline cursor-pointer"
                        >
                          {syncedCnt}
                        </button>
                      ) : (
                        <span className="text-slate-400">0</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {pendingCnt}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {syncIso ? formatShortTime(syncIso) : 'Never'}
                    </td>
                    <td className="py-2.5 px-4">
                      <select
                        aria-label={`Offline alert threshold for ${String(d.device_name)}`}
                        value={String(thresholdSec)}
                        onChange={(e) => handleUpdateOfflineThreshold(String(d.id), Number(e.target.value))}
                        className="px-2 py-1 text-xs border border-slate-200 rounded bg-white text-slate-700"
                      >
                        <option value="60">1 min</option>
                        <option value="180">3 min</option>
                        <option value="300">5 min</option>
                        <option value="900">15 min</option>
                        <option value="1800">30 min</option>
                      </select>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {confirmDeleteDeviceId === String(d.id) ? (
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={deletingDeviceId === String(d.id)}
                            onClick={() => handleDeleteDevice(String(d.id))}
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-red-600 rounded hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                          >
                            {deletingDeviceId === String(d.id) ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            disabled={deletingDeviceId === String(d.id)}
                            onClick={() => setConfirmDeleteDeviceId(null)}
                            className="px-2.5 py-1 text-[11px] font-medium text-slate-700 border border-slate-200 rounded hover:bg-slate-100 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-3">
                          {d.status === 'PENDING_APPROVAL' && (
                            <button
                              type="button"
                              onClick={() => handleDeviceAction(String(d.id), 'approve')}
                              className="text-emerald-700 font-medium hover:underline cursor-pointer"
                            >
                              Approve Phone
                            </button>
                          )}
                          {d.status !== 'REVOKED' && (
                            <button
                              type="button"
                              onClick={() => handleDeviceAction(String(d.id), 'revoke')}
                              className="text-amber-700 font-medium hover:underline cursor-pointer"
                            >
                              Disable
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={deletingDeviceId === String(d.id)}
                            onClick={() => setConfirmDeleteDeviceId(String(d.id))}
                            className="text-red-700 font-medium hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Connected Websites &amp; Apps</h3>
            <p className="text-xs text-slate-500">
              External websites using API keys and webhook notifications.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenApiModal}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>View Integration API</span>
          </button>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/50">
              <th className="py-2.5 px-4 font-medium">Website / App</th>
              <th className="py-2.5 px-4 font-medium">Client ID</th>
              <th className="py-2.5 px-4 font-medium">Key Prefix</th>
              <th className="py-2.5 px-4 font-medium">Webhook URL</th>
              <th className="py-2.5 px-4 font-medium text-right">Webhooks Sent</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {integrations.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-slate-500">
                  No websites or apps connected yet.
                </td>
              </tr>
            ) : (
              integrations.map((intItem) => (
                <tr key={String(intItem.id)} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-medium">{String(intItem.name)}</td>
                  <td className="py-2.5 px-4 font-mono">{String(intItem.client_id)}</td>
                  <td className="py-2.5 px-4 font-mono">{String(intItem.api_key_prefix)}...</td>
                  <td className="py-2.5 px-4 font-mono text-slate-600">{String(intItem.webhook_url || '-')}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                    {deliveries.filter((dl) => dl.integration_id === intItem.id).length}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowDeveloperDocs((prev) => !prev)}
          className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
        >
          <div>
            <div className="text-sm font-semibold text-slate-900">
              Website Integration Guide &amp; Setup Reference (সহজ গাইড ও কোড)
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              সাধারণ ব্যবহারকারীর জন্য সহজ বাংলায় ওয়েবসাইট ও ফোন সংযোগ গাইড এবং ডেভেলপারদের API কোড।
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0">
            <span>{showDeveloperDocs ? 'Hide Guide' : 'Show Guide'}</span>
            {showDeveloperDocs ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>
      </div>

      {showDeveloperDocs && (
        <IntegrationDocsPanel
          activeDoc={activeDoc}
          onSelectDoc={setActiveDoc}
          issuedPairingToken={issuedPairingToken}
          issuedIntegrationCreds={issuedIntegrationCreds}
        />
      )}
    </div>
  );
}
