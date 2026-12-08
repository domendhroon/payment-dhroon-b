import React, { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { FeedbackMessage, humanizeStatus, NavTab } from '../../lib/dashboardTypes';
import { StatusLabel } from '../common/StatusLabel';

interface ReceivingAccountsTabProps {
  token: string;
  isSuperAdmin: boolean;
  selectedBusinessId?: string;
  businesses: Array<Record<string, unknown>>;
  providers: Array<Record<string, unknown>>;
  accounts: Array<Record<string, unknown>>;
  devices: Array<Record<string, unknown>>;
  totalPhonesCount: number;
  onSelectTab: (tab: NavTab) => void;
  onRefreshWorkspace: () => Promise<void>;
  onFeedback: (msg: FeedbackMessage | null) => void;
  onApiError: (err: unknown, fallback: string) => void;
}

export function ReceivingAccountsTab({
  token,
  isSuperAdmin,
  selectedBusinessId,
  businesses,
  providers,
  accounts,
  devices,
  totalPhonesCount,
  onSelectTab,
  onRefreshWorkspace,
  onFeedback,
  onApiError,
}: ReceivingAccountsTabProps) {
  const [newBizName, setNewBizName] = useState('');
  const [newBizCode, setNewBizCode] = useState('');

  const [accBizId, setAccBizId] = useState(() => selectedBusinessId || String(businesses[0]?.id || ''));
  const [accProvider, setAccProvider] = useState('BKASH');
  const [accNumber, setAccNumber] = useState('');
  const [accHolder, setAccHolder] = useState('');
  const [accType, setAccType] = useState('MERCHANT');
  const [accDeviceId, setAccDeviceId] = useState('');
  const [accSimSlot, setAccSimSlot] = useState('');

  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [editAccNumber, setEditAccNumber] = useState('');
  const [editAccHolder, setEditAccHolder] = useState('');
  const [editAccType, setEditAccType] = useState('MERCHANT');
  const [editAccDeviceId, setEditAccDeviceId] = useState('');
  const [editAccSimSlot, setEditAccSimSlot] = useState('');
  const [confirmDeleteAccId, setConfirmDeleteAccId] = useState<string | null>(null);
  const [savingAccountId, setSavingAccountId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedBusinessId) {
      setAccBizId(selectedBusinessId);
      setAccDeviceId('');
      return;
    }
    const firstBizId = String(businesses[0]?.id || '');
    if (firstBizId) {
      setAccBizId((prev) => prev || firstBizId);
    }
  }, [selectedBusinessId, businesses]);

  async function handleCreateBusiness(e: React.FormEvent) {
    e.preventDefault();
    onFeedback(null);
    try {
      await apiFetch('/api/v1/admin/businesses', {
        method: 'POST',
        token,
        body: { code: newBizCode, name: newBizName },
      });
      setNewBizCode('');
      setNewBizName('');
      onFeedback({ type: 'ok', text: 'Shop / business added.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not add shop');
    }
  }

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault();
    onFeedback(null);
    try {
      await apiFetch('/api/v1/admin/accounts', {
        method: 'POST',
        token,
        body: {
          businessId: accBizId,
          providerCode: accProvider,
          accountNumber: accNumber,
          accountHolderName: accHolder,
          accountType: accType,
          deviceId: accDeviceId || null,
          simSlot: accSimSlot !== '' ? Number(accSimSlot) : null,
        },
      });
      setAccNumber('');
      setAccHolder('');
      setAccDeviceId('');
      setAccSimSlot('');
      onFeedback({ type: 'ok', text: 'Receiving number saved.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not save receiving number');
    }
  }

  function startEditAccount(acc: Record<string, unknown>) {
    setConfirmDeleteAccId(null);
    setEditingAccountId(String(acc.id));
    setEditAccNumber(String(acc.account_number || ''));
    setEditAccHolder(String(acc.account_holder_name || ''));
    setEditAccType(String(acc.account_type || 'MERCHANT'));
    setEditAccDeviceId(acc.device_id ? String(acc.device_id) : '');
    setEditAccSimSlot(acc.sim_slot !== null && acc.sim_slot !== undefined ? String(acc.sim_slot) : '');
  }

  async function handleSaveAccountEdit(accountId: string) {
    onFeedback(null);
    setSavingAccountId(accountId);
    try {
      await apiFetch(`/api/v1/admin/accounts/${encodeURIComponent(accountId)}`, {
        method: 'PATCH',
        token,
        body: {
          accountNumber: editAccNumber,
          accountHolderName: editAccHolder,
          accountType: editAccType,
          deviceId: editAccDeviceId || null,
          simSlot: editAccSimSlot !== '' ? Number(editAccSimSlot) : null,
        },
      });
      setEditingAccountId(null);
      onFeedback({ type: 'ok', text: 'Receiving number updated.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not update receiving number');
    } finally {
      setSavingAccountId(null);
    }
  }

  async function handleToggleAccountActive(acc: Record<string, unknown>) {
    const accountId = String(acc.id);
    const nextActive = !Boolean(acc.is_active);
    onFeedback(null);
    setSavingAccountId(accountId);
    try {
      await apiFetch(`/api/v1/admin/accounts/${encodeURIComponent(accountId)}`, {
        method: 'PATCH',
        token,
        body: { isActive: nextActive },
      });
      setConfirmDeleteAccId(null);
      onFeedback({
        type: 'ok',
        text: nextActive ? 'Receiving number enabled.' : 'Receiving number disabled.',
      });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not change receiving number status');
    } finally {
      setSavingAccountId(null);
    }
  }

  async function handleDeleteAccount(accountId: string) {
    onFeedback(null);
    setSavingAccountId(accountId);
    try {
      await apiFetch(`/api/v1/admin/accounts/${encodeURIComponent(accountId)}`, {
        method: 'DELETE',
        token,
      });
      setConfirmDeleteAccId(null);
      if (editingAccountId === accountId) {
        setEditingAccountId(null);
      }
      onFeedback({ type: 'ok', text: 'Receiving number deleted.' });
      await onRefreshWorkspace();
    } catch (err) {
      onApiError(err, 'Could not delete receiving number');
    } finally {
      setSavingAccountId(null);
    }
  }

  return (
    <div className="space-y-6">
      {isSuperAdmin && (
        <form
          onSubmit={handleCreateBusiness}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">1. Add a Shop or Business</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Each shop keeps its own receiving numbers, Android phones, and payment records separate.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Short Code</label>
              <input
                required
                minLength={2}
                maxLength={40}
                pattern="[A-Za-z0-9_-]+"
                title="Use letters, numbers, underscores (_) or hyphens (-) without spaces"
                value={newBizCode}
                onChange={(e) => setNewBizCode(e.target.value)}
                placeholder="e.g. DHROON_SHOP"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Shop / Business Name</label>
              <input
                required
                value={newBizName}
                onChange={(e) => setNewBizName(e.target.value)}
                placeholder="e.g. Dhroon Commerce Ltd"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Add Shop
            </button>
          </div>
        </form>
      )}

      <form
        onSubmit={handleCreateAccount}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div>
          <h2 className="text-sm font-semibold text-slate-900">2. Add a Receiving Number (bKash / Nagad / Bank)</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Add the wallet or bank numbers where customers send payments.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Shop / Business</label>
            <select
              required
              value={accBizId}
              onChange={(e) => {
                setAccBizId(e.target.value);
                setAccDeviceId('');
              }}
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
            <label className="block text-xs font-medium text-slate-700 mb-1">Payment Provider</label>
            <select
              value={accProvider}
              onChange={(e) => setAccProvider(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              {providers.map((p) => (
                <option key={String(p.id)} value={String(p.code)}>
                  {String(p.name)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Mobile / Account Number</label>
            <input
              required
              value={accNumber}
              onChange={(e) => setAccNumber(e.target.value)}
              placeholder="e.g. 01711000001"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Account Holder Name</label>
            <input
              required
              value={accHolder}
              onChange={(e) => setAccHolder(e.target.value)}
              placeholder="e.g. Dhroon Merchant"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Account Type</label>
            <select
              value={accType}
              onChange={(e) => setAccType(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="MERCHANT">Merchant</option>
              <option value="AGENT">Agent</option>
              <option value="PERSONAL">Personal</option>
              <option value="BANK_ACCOUNT">Bank Account</option>
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-medium text-slate-700">
                Linked Android Phone (Optional)
              </label>
              <button
                type="button"
                onClick={() => onSelectTab('devices')}
                className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
              >
                {totalPhonesCount} phone{totalPhonesCount === 1 ? '' : 's'} added · Manage
              </button>
            </div>
            <select
              value={accDeviceId}
              onChange={(e) => setAccDeviceId(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="">Any / Shared Phone</option>
              {devices
                .filter((d) => (!accBizId || String(d.business_id) === accBizId) && String(d.status) !== 'REVOKED')
                .map((d) => (
                  <option key={String(d.id)} value={String(d.id)}>
                    {String(d.device_name || d.device_uid)} ({humanizeStatus(String(d.status))})
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">SIM Slot (Optional)</label>
            <select
              value={accSimSlot}
              onChange={(e) => setAccSimSlot(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="">Any SIM</option>
              <option value="0">SIM 1</option>
              <option value="1">SIM 2</option>
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              className="w-full sm:w-auto px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Save Receiving Number
            </button>
          </div>
        </div>
      </form>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Saved Receiving Numbers</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Numbers linked to an Android phone only appear at checkout while that phone is Online, and multiple online numbers rotate automatically across orders.
            </p>
          </div>
        </div>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50/50">
              <th className="py-2.5 px-4 font-medium">Shop</th>
              <th className="py-2.5 px-4 font-medium">Provider</th>
              <th className="py-2.5 px-4 font-medium">Number</th>
              <th className="py-2.5 px-4 font-medium">Holder &amp; Type</th>
              <th className="py-2.5 px-4 font-medium">Phone / SIM</th>
              <th className="py-2.5 px-4 font-medium">Status</th>
              <th className="py-2.5 px-4 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {accounts.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-slate-500">
                  No receiving numbers added yet. Use the form above to add one.
                </td>
              </tr>
            ) : (
              accounts.map((a) => {
                const accId = String(a.id);
                const accRowBizId = String(a.business_id || '');
                const isEditing = editingAccountId === accId;
                const isConfirmingDelete = confirmDeleteAccId === accId;
                const isActive = Boolean(a.is_active);
                const isBusy = savingAccountId === accId;
                const simLabel =
                  a.sim_slot !== null && a.sim_slot !== undefined
                    ? `SIM ${Number(a.sim_slot) + 1}`
                    : null;
                const linkedDev = a.device_id
                  ? devices.find((d) => String(d.id) === String(a.device_id))
                  : undefined;
                const linkedDevOnline = linkedDev
                  ? Boolean((linkedDev.reliability as Record<string, unknown> | undefined)?.isOnline)
                  : null;

                return (
                  <tr key={accId} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-medium text-slate-900">{String(a.business_name)}</td>
                    <td className="py-2.5 px-4">{String(a.provider_name)}</td>
                    <td className="py-2.5 px-4 font-mono">
                      {isEditing ? (
                        <input
                          type="text"
                          required
                          value={editAccNumber}
                          onChange={(e) => setEditAccNumber(e.target.value)}
                          className="w-36 px-2 py-1 text-xs font-mono border border-slate-300 rounded-md bg-white"
                        />
                      ) : (
                        String(a.account_number)
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {isEditing ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            required
                            value={editAccHolder}
                            onChange={(e) => setEditAccHolder(e.target.value)}
                            className="w-32 px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                          />
                          <select
                            value={editAccType}
                            onChange={(e) => setEditAccType(e.target.value)}
                            className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                          >
                            <option value="MERCHANT">Merchant</option>
                            <option value="AGENT">Agent</option>
                            <option value="PERSONAL">Personal</option>
                            <option value="BANK_ACCOUNT">Bank Account</option>
                          </select>
                        </div>
                      ) : (
                        <>
                          {String(a.account_holder_name)} · {humanizeStatus(String(a.account_type))}
                        </>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {isEditing ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            value={editAccDeviceId}
                            onChange={(e) => setEditAccDeviceId(e.target.value)}
                            className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white max-w-[140px]"
                          >
                            <option value="">Any Phone</option>
                            {devices
                              .filter(
                                (d) =>
                                  String(d.business_id) === accRowBizId &&
                                  String(d.status) !== 'REVOKED'
                              )
                              .map((d) => (
                                <option key={String(d.id)} value={String(d.id)}>
                                  {String(d.device_name || d.device_uid)}
                                </option>
                              ))}
                          </select>
                          <select
                            value={editAccSimSlot}
                            onChange={(e) => setEditAccSimSlot(e.target.value)}
                            className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                          >
                            <option value="">Any SIM</option>
                            <option value="0">SIM 1</option>
                            <option value="1">SIM 2</option>
                          </select>
                        </div>
                      ) : a.device_name ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-slate-700 font-medium">
                            {String(a.device_name)}
                            {simLabel ? ` · ${simLabel}` : ''}
                          </span>
                          {linkedDev && (
                            <StatusLabel
                              status={
                                String(linkedDev.status) === 'ACTIVE'
                                  ? linkedDevOnline
                                    ? 'ONLINE'
                                    : 'OFFLINE'
                                  : String(linkedDev.status)
                              }
                            />
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">
                          {simLabel ? `Any Phone · ${simLabel}` : 'Unassigned'}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4">
                      <StatusLabel status={isActive ? String(a.verification_status) : 'DISABLED'} />
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {isEditing ? (
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSaveAccountEdit(accId)}
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-slate-900 rounded hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                          >
                            {isBusy ? 'Saving...' : 'Save'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setEditingAccountId(null)}
                            className="px-2.5 py-1 text-[11px] font-medium text-slate-700 border border-slate-200 rounded hover:bg-slate-100 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : isConfirmingDelete ? (
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDeleteAccount(accId)}
                            className="px-2.5 py-1 text-[11px] font-medium text-white bg-red-600 rounded hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                          >
                            {isBusy ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteAccId(null)}
                            className="px-2.5 py-1 text-[11px] font-medium text-slate-700 border border-slate-200 rounded hover:bg-slate-100 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => startEditAccount(a)}
                            className="px-2.5 py-1 text-[11px] font-medium text-slate-700 border border-slate-200 rounded hover:bg-slate-100 cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleAccountActive(a)}
                            className="px-2.5 py-1 text-[11px] font-medium text-slate-700 border border-slate-200 rounded hover:bg-slate-100 cursor-pointer"
                          >
                            {isActive ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteAccId(accId)}
                            className="px-2.5 py-1 text-[11px] font-medium text-red-700 border border-red-200 rounded hover:bg-red-50 cursor-pointer"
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
    </div>
  );
}
