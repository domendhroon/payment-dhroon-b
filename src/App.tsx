import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BookOpen,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  KeyRound,
  LogOut,
  Menu,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { AuthGate, AuthUser } from './components/AuthGate';
import { HostedCheckoutPage } from './components/HostedCheckoutPage';
import { IntegrationApiDocsModal } from './components/IntegrationApiDocsModal';
import { DocSection, IntegrationDocsPanel } from './components/IntegrationDocsPanel';
import { WebsiteCheckoutDemo } from './components/WebsiteCheckoutDemo';
import { ApiError, apiFetch, formatMinor } from './lib/api';

function parseCheckoutRoute(): { invoiceRef: string | null; returnUrl: string | null; isDemo: boolean } {
  if (typeof window === 'undefined') return { invoiceRef: null, returnUrl: null, isDemo: false };
  const params = new URLSearchParams(window.location.search);
  const returnUrl = params.get('returnUrl');
  const queryPay = params.get('pay')?.trim();
  const pathMatch = window.location.pathname.match(/^\/pay\/([^/]+)\/?$/i);
  if (pathMatch && pathMatch[1]) {
    return { invoiceRef: decodeURIComponent(pathMatch[1]), returnUrl, isDemo: false };
  }
  if (queryPay) {
    return { invoiceRef: queryPay, returnUrl, isDemo: false };
  }
  const isDemoPath = /^\/demo\/?$/i.test(window.location.pathname) || params.has('demo');
  return { invoiceRef: null, returnUrl, isDemo: isDemoPath };
}

type NavTab =
  | 'overview'
  | 'verifications'
  | 'invoices'
  | 'transactions'
  | 'tenants'
  | 'devices'
  | 'security'
  | 'demo';

interface DashboardStats {
  invoices: {
    total_invoices: number;
    paid_invoices: number;
    manual_pending_invoices: number;
    awaiting_invoices: number;
    paid_volume_minor: number;
  };
  transactions: {
    total_transactions: number;
    auto_verified_count: number;
    manual_verified_count: number;
    flagged_count: number;
  };
  devices: {
    total_devices: number;
    active_devices: number;
    pending_devices: number;
    revoked_devices: number;
  };
  alerts: {
    open_alerts: number;
  };
}

const STATUS_LABELS: Record<string, string> = {
  PAID: 'Paid',
  SUCCESSFUL: 'Paid',
  AUTO_VERIFIED: 'Auto-Matched',
  MANUAL_VERIFIED: 'Confirmed',
  ONLINE: 'Online',
  SYNCED: 'Synced',
  ACTIVE: 'Active',
  DELIVERED: 'Delivered',
  RESOLVED: 'Resolved',
  VERIFIED: 'Verified',
  PARSED: 'Parsed',
  INCOMING: 'Received',
  OUTGOING: 'Sent Out',
  MANUAL_VERIFICATION_PENDING: 'Needs Review',
  REVIEW_REQUIRED: 'Needs Review',
  PENDING_VERIFICATION: 'Waiting for Payment',
  AUTO_VERIFICATION_PENDING: 'Checking SMS',
  PENDING_APPROVAL: 'Needs Approval',
  UNPAID: 'Unpaid',
  UNVERIFIED: 'Pending Check',
  UNPARSED: 'Unrecognized SMS',
  OVERPAID: 'Overpaid',
  OPEN: 'Open',
  MEDIUM: 'Medium',
  LOW: 'Low',
  REJECTED: 'Rejected',
  DUPLICATE: 'Duplicate',
  OFFLINE: 'Offline',
  FAILED: 'Failed',
  DEAD_LETTER: 'Failed',
  REVOKED: 'Disabled',
  DISABLED: 'Disabled',
  EXPIRED: 'Expired',
  CRITICAL: 'Critical',
  HIGH: 'High Risk',
  MFS_TRANSFER: 'Mobile Money',
  BANK_TRANSFER: 'Bank Transfer',
  COD: 'Cash on Delivery',
};

function humanizeStatus(status: string): string {
  if (STATUS_LABELS[status]) return STATUS_LABELS[status];
  return status
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function StatusLabel({ status }: { status: string }) {
  const color =
    status === 'PAID' ||
    status === 'SUCCESSFUL' ||
    status === 'ONLINE' ||
    status === 'SYNCED' ||
    status === 'PARSED' ||
    status === 'ACTIVE' ||
    status === 'AUTO_VERIFIED' ||
    status === 'MANUAL_VERIFIED' ||
    status === 'DELIVERED' ||
    status === 'RESOLVED' ||
    status === 'VERIFIED' ||
    status === 'INCOMING'
      ? 'text-emerald-700'
      : status === 'MANUAL_VERIFICATION_PENDING' ||
        status === 'PENDING_APPROVAL' ||
        status === 'PENDING_VERIFICATION' ||
        status === 'REVIEW_REQUIRED' ||
        status === 'OVERPAID' ||
        status === 'AUTO_VERIFICATION_PENDING' ||
        status === 'UNVERIFIED' ||
        status === 'UNPARSED' ||
        status === 'OPEN' ||
        status === 'MEDIUM'
      ? 'text-amber-700'
      : status === 'REJECTED' ||
        status === 'DUPLICATE' ||
        status === 'OFFLINE' ||
        status === 'FAILED' ||
        status === 'REVOKED' ||
        status === 'DISABLED' ||
        status === 'EXPIRED' ||
        status === 'CRITICAL' ||
        status === 'HIGH' ||
        status === 'DEAD_LETTER'
      ? 'text-red-700'
      : 'text-slate-600';

  return (
    <span title={status} className={`text-xs font-medium whitespace-nowrap ${color}`}>
      {humanizeStatus(status)}
    </span>
  );
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

function formatShortTime(value: unknown): string {
  if (!value) return '-';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function App() {
  const [checkoutRoute, setCheckoutRoute] = useState<{
    invoiceRef: string | null;
    returnUrl: string | null;
    isDemo: boolean;
  }>(() => parseCheckoutRoute());

  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [tab, setTab] = useState<NavTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedBusinessId, setSelectedBusinessId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setCheckoutRoute(parseCheckoutRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  function openHostedCheckout(invoiceRef: string) {
    const nextPath = `/pay/${encodeURIComponent(invoiceRef)}`;
    window.history.pushState({}, '', nextPath);
    setCheckoutRoute({ invoiceRef, returnUrl: null, isDemo: false });
  }

  function closeHostedCheckout() {
    window.history.pushState({}, '', '/');
    setCheckoutRoute({ invoiceRef: null, returnUrl: null, isDemo: false });
    if (token) {
      loadWorkspace();
    }
  }

  function openPublicDemo() {
    window.history.pushState({}, '', '/demo');
    setCheckoutRoute({ invoiceRef: null, returnUrl: null, isDemo: true });
  }

  function closePublicDemo() {
    window.history.pushState({}, '', '/');
    setCheckoutRoute({ invoiceRef: null, returnUrl: null, isDemo: false });
  }

  const handleApiError = useCallback((err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 401) {
      setToken(null);
      setUser(null);
      setFeedback(null);
      setSessionNotice('Your session expired or the server restarted. Please sign in again.');
      return;
    }
    setFeedback({ type: 'err', text: err instanceof Error ? err.message : fallback });
  }, []);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [businesses, setBusinesses] = useState<Array<Record<string, unknown>>>([]);
  const [providers, setProviders] = useState<Array<Record<string, unknown>>>([]);
  const [accounts, setAccounts] = useState<Array<Record<string, unknown>>>([]);
  const [invoices, setInvoices] = useState<Array<Record<string, unknown>>>([]);
  const [transactions, setTransactions] = useState<Array<Record<string, unknown>>>([]);
  const [smsEvents, setSmsEvents] = useState<Array<Record<string, unknown>>>([]);
  const [pendingVerifications, setPendingVerifications] = useState<Array<Record<string, unknown>>>([]);
  const [devices, setDevices] = useState<Array<Record<string, unknown>>>([]);
  const [integrations, setIntegrations] = useState<Array<Record<string, unknown>>>([]);
  const [deliveries, setDeliveries] = useState<Array<Record<string, unknown>>>([]);
  const [alerts, setAlerts] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [reconciliation, setReconciliation] = useState<Array<Record<string, unknown>>>([]);

  const [newBizName, setNewBizName] = useState('');
  const [newBizCode, setNewBizCode] = useState('');

  const [accBizId, setAccBizId] = useState('');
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

  const [invBizId, setInvBizId] = useState('');
  const [invRef, setInvRef] = useState('');
  const [invAmountBdt, setInvAmountBdt] = useState('500');
  const [invProvider, setInvProvider] = useState('');
  const [invChannel, setInvChannel] = useState<'MFS_TRANSFER' | 'BANK_TRANSFER' | 'COD'>('MFS_TRANSFER');

  const [pairBizId, setPairBizId] = useState('');
  const [pairLabel, setPairLabel] = useState('');
  const [issuedPairingToken, setIssuedPairingToken] = useState<string | null>(null);
  const [pairingTokens, setPairingTokens] = useState<Array<Record<string, unknown>>>([]);
  const [confirmDeleteDeviceId, setConfirmDeleteDeviceId] = useState<string | null>(null);
  const [deletingDeviceId, setDeletingDeviceId] = useState<string | null>(null);

  const [intBizId, setIntBizId] = useState('');
  const [intName, setIntName] = useState('');
  const [intWebhookUrl, setIntWebhookUrl] = useState('');
  const [issuedIntegrationCreds, setIssuedIntegrationCreds] = useState<{
    apiKey: string;
    webhookSecret: string;
  } | null>(null);

  const [smsTestSender, setSmsTestSender] = useState('bKash');
  const [smsTestBody, setSmsTestBody] = useState(
    'You have received Tk 500.00 from 01711223344. Fee Tk 0.00. TrxID BK882299AA'
  );
  const [smsTestResult, setSmsTestResult] = useState<Record<string, unknown> | null>(null);

  const [reviewReasons, setReviewReasons] = useState<Record<string, string>>({});
  const [activeDoc, setActiveDoc] = useState<DocSection>('external');
  const [showDeveloperDocs, setShowDeveloperDocs] = useState(true);
  const [integrationApiModalOpen, setIntegrationApiModalOpen] = useState(false);

  function selectTab(nextTab: NavTab) {
    setTab(nextTab);
    setMobileNavOpen(false);
  }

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

  const loadWorkspace = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    const bizQuery = selectedBusinessId ? `?businessId=${encodeURIComponent(selectedBusinessId)}` : '';
    try {
      const [
        statsRes,
        bizRes,
        provRes,
        accRes,
        invRes,
        txRes,
        smsRes,
        verRes,
        devRes,
        pairTokRes,
        intRes,
        delRes,
        alertRes,
        auditRes,
        repRes,
      ] = await Promise.all([
        apiFetch<DashboardStats>(`/api/v1/admin/dashboard/stats${bizQuery}`, { token }),
        apiFetch<{ businesses: Array<Record<string, unknown>> }>('/api/v1/admin/businesses', { token }),
        apiFetch<{ providers: Array<Record<string, unknown>> }>('/api/v1/admin/providers', { token }),
        apiFetch<{ accounts: Array<Record<string, unknown>> }>(`/api/v1/admin/accounts${bizQuery}`, { token }).catch(() => ({ accounts: [] })),
        apiFetch<{ invoices: Array<Record<string, unknown>> }>(`/api/v1/admin/invoices${bizQuery}`, { token }).catch(() => ({ invoices: [] })),
        apiFetch<{ transactions: Array<Record<string, unknown>> }>(`/api/v1/admin/transactions${bizQuery}`, { token }).catch(() => ({ transactions: [] })),
        apiFetch<{ smsEvents: Array<Record<string, unknown>> }>(`/api/v1/admin/sms-events${bizQuery}`, { token }).catch(() => ({ smsEvents: [] })),
        apiFetch<{ pendingVerifications: Array<Record<string, unknown>> }>(`/api/v1/admin/verifications/pending${bizQuery}`, { token }).catch(() => ({ pendingVerifications: [] })),
        apiFetch<{ devices: Array<Record<string, unknown>> }>(`/api/v1/admin/devices${bizQuery}`, { token }).catch(() => ({ devices: [] })),
        apiFetch<{ pairingTokens: Array<Record<string, unknown>> }>(`/api/v1/admin/devices/pairing-tokens${bizQuery}`, { token }).catch(() => ({ pairingTokens: [] })),
        apiFetch<{ integrations: Array<Record<string, unknown>> }>(`/api/v1/admin/integrations${bizQuery}`, { token }).catch(() => ({ integrations: [] })),
        apiFetch<{ deliveries: Array<Record<string, unknown>> }>(`/api/v1/admin/webhooks/deliveries${bizQuery}`, { token }).catch(() => ({ deliveries: [] })),
        apiFetch<{ alerts: Array<Record<string, unknown>> }>(`/api/v1/admin/security/alerts${bizQuery}`, { token }).catch(() => ({ alerts: [] })),
        apiFetch<{ auditLogs: Array<Record<string, unknown>> }>(`/api/v1/admin/audit-logs${bizQuery}`, { token }).catch(() => ({ auditLogs: [] })),
        apiFetch<{ byProvider: Array<Record<string, unknown>> }>(`/api/v1/admin/reports/reconciliation${bizQuery}`, { token }).catch(() => ({ byProvider: [] })),
      ]);

      setStats(statsRes);
      setBusinesses(bizRes.businesses);
      setProviders(provRes.providers);
      setAccounts(accRes.accounts);
      setInvoices(invRes.invoices);
      setTransactions(txRes.transactions);
      setSmsEvents(smsRes.smsEvents);
      setPendingVerifications(verRes.pendingVerifications);
      setDevices(devRes.devices);
      setPairingTokens(pairTokRes.pairingTokens);
      setIntegrations(intRes.integrations);
      setDeliveries(delRes.deliveries);
      setAlerts(alertRes.alerts);
      setAuditLogs(auditRes.auditLogs);
      setReconciliation(repRes.byProvider);

      const firstBizId = String(bizRes.businesses[0]?.id || '');
      if (firstBizId) {
        setAccBizId((prev) => prev || firstBizId);
        setInvBizId((prev) => prev || firstBizId);
        setPairBizId((prev) => prev || firstBizId);
        setIntBizId((prev) => prev || firstBizId);
      }
    } catch (err) {
      handleApiError(err, 'Unable to load dashboard data');
    } finally {
      setLoading(false);
    }
  }, [token, selectedBusinessId, handleApiError]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  async function handleLogout() {
    if (token) {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', token }).catch(() => {});
    }
    setToken(null);
    setUser(null);
  }

  async function handleCreateBusiness(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch('/api/v1/admin/businesses', {
        method: 'POST',
        token,
        body: { code: newBizCode, name: newBizName },
      });
      setNewBizCode('');
      setNewBizName('');
      setFeedback({ type: 'ok', text: 'Shop / business added.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not add shop');
    }
  }

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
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
      setFeedback({ type: 'ok', text: 'Receiving number saved.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not save receiving number');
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
    setFeedback(null);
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
      setFeedback({ type: 'ok', text: 'Receiving number updated.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not update receiving number');
    } finally {
      setSavingAccountId(null);
    }
  }

  async function handleToggleAccountActive(acc: Record<string, unknown>) {
    const accountId = String(acc.id);
    const nextActive = !Boolean(acc.is_active);
    setFeedback(null);
    setSavingAccountId(accountId);
    try {
      await apiFetch(`/api/v1/admin/accounts/${encodeURIComponent(accountId)}`, {
        method: 'PATCH',
        token,
        body: { isActive: nextActive },
      });
      setConfirmDeleteAccId(null);
      setFeedback({
        type: 'ok',
        text: nextActive ? 'Receiving number enabled.' : 'Receiving number disabled.',
      });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not change receiving number status');
    } finally {
      setSavingAccountId(null);
    }
  }

  async function handleDeleteAccount(accountId: string) {
    setFeedback(null);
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
      setFeedback({ type: 'ok', text: 'Receiving number deleted.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not delete receiving number');
    } finally {
      setSavingAccountId(null);
    }
  }

  async function handleCreateInvoice(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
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
      setFeedback({ type: 'ok', text: 'Payment request created.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not create payment request');
    }
  }

  async function handleReviewAttempt(attemptId: string, action: 'confirm' | 'reject', transactionId?: string) {
    setFeedback(null);
    const reason =
      reviewReasons[attemptId]?.trim() ||
      (action === 'confirm' ? 'Confirmed after checking payment statement' : 'Rejected by reviewer');
    try {
      await apiFetch(`/api/v1/admin/verifications/${attemptId}/${action}`, {
        method: 'POST',
        token,
        body: { reason, transactionId: transactionId || undefined },
      });
      setFeedback({
        type: 'ok',
        text: action === 'confirm' ? 'Payment marked as paid.' : 'Payment rejected.',
      });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Action failed');
    }
  }

  async function handleIssuePairingToken(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await apiFetch<{ pairingToken: string }>('/api/v1/admin/devices/pairing-token', {
        method: 'POST',
        token,
        body: { businessId: pairBizId, label: pairLabel },
      });
      setIssuedPairingToken(res.pairingToken);
      setPairLabel('');
      setFeedback({ type: 'ok', text: 'Pairing code created. It stays valid until you delete it.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not create pairing code');
    }
  }

  async function handleDeletePairingToken(tokenId: string) {
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/admin/devices/pairing-tokens/${tokenId}`, {
        method: 'DELETE',
        token,
      });
      setFeedback({ type: 'ok', text: 'Pairing code deleted.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not delete pairing code');
    }
  }

  async function handleDeviceAction(deviceId: string, action: 'approve' | 'revoke') {
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/admin/devices/${deviceId}/${action}`, {
        method: 'POST',
        token,
        body: action === 'revoke' ? { reason: 'Disabled from dashboard' } : {},
      });
      setFeedback({ type: 'ok', text: action === 'approve' ? 'Phone approved and active.' : 'Phone disabled.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not update phone');
    }
  }

  async function handleDeleteDevice(deviceId: string) {
    setFeedback(null);
    setDeletingDeviceId(deviceId);
    try {
      await apiFetch(`/api/v1/admin/devices/${encodeURIComponent(deviceId)}`, {
        method: 'DELETE',
        token,
      });
      setConfirmDeleteDeviceId(null);
      setFeedback({ type: 'ok', text: 'Android phone deleted.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not delete phone');
    } finally {
      setDeletingDeviceId(null);
    }
  }

  async function handleCheckOfflineDevices() {
    setFeedback(null);
    try {
      const res = await apiFetch<{ offlineAlertsTriggered: Array<Record<string, unknown>> }>(
        '/api/v1/admin/devices/check-offline',
        { method: 'POST', token }
      );
      setFeedback({
        type: 'ok',
        text: `Phone check finished: ${res.offlineAlertsTriggered.length} offline alert(s) found.`,
      });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Offline check failed');
    }
  }

  async function handleUpdateOfflineThreshold(deviceId: string, offlineThresholdSec: number) {
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/admin/devices/${deviceId}`, {
        method: 'PATCH',
        token,
        body: { offlineThresholdSec },
      });
      setFeedback({ type: 'ok', text: `Offline alert limit updated to ${formatDuration(offlineThresholdSec)}.` });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not update limit');
    }
  }

  async function handleCreateIntegration(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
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
      setIssuedIntegrationCreds({ apiKey: res.apiKey, webhookSecret: res.webhookSecret });
      setIntName('');
      setIntWebhookUrl('');
      setFeedback({ type: 'ok', text: 'API connection created. Copy and save the API key now.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not create API connection');
    }
  }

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
      handleApiError(err, 'Could not read SMS message');
    }
  }

  async function handleResolveAlert(alertId: string) {
    try {
      await apiFetch(`/api/v1/admin/security/alerts/${alertId}/resolve`, { method: 'POST', token });
      setFeedback({ type: 'ok', text: 'Alert marked as resolved.' });
      await loadWorkspace();
    } catch (err) {
      handleApiError(err, 'Could not resolve alert');
    }
  }

  if (checkoutRoute.invoiceRef) {
    return (
      <HostedCheckoutPage
        invoiceRef={checkoutRoute.invoiceRef}
        returnUrl={checkoutRoute.returnUrl}
        onExit={token ? closeHostedCheckout : undefined}
      />
    );
  }

  if (checkoutRoute.isDemo && (!token || !user)) {
    return (
      <div className="min-h-screen bg-slate-50 px-4 py-6 sm:px-6">
        <div className="max-w-6xl mx-auto">
          <WebsiteCheckoutDemo onExitDemo={closePublicDemo} />
        </div>
      </div>
    );
  }

  if (!token || !user) {
    return (
      <AuthGate
        notice={sessionNotice}
        onOpenDemo={openPublicDemo}
        onAuthenticated={(newToken, authUser) => {
          setSessionNotice(null);
          setFeedback(null);
          if (checkoutRoute.isDemo) {
            setTab('demo');
            window.history.pushState({}, '', '/');
            setCheckoutRoute({ invoiceRef: null, returnUrl: null, isDemo: false });
          }
          setToken(newToken);
          setUser(authUser);
        }}
      />
    );
  }

  const pendingCount = stats?.invoices.manual_pending_invoices ?? pendingVerifications.length;
  const openAlertCount = stats?.alerts.open_alerts ?? 0;
  const totalPhonesCount = devices.length;
  const onlinePhonesCount = devices.filter((d) =>
    Boolean((d.reliability as Record<string, unknown> | undefined)?.isOnline)
  ).length;
  const offlinePhonesCount = devices.filter(
    (d) =>
      String(d.status) === 'ACTIVE' &&
      !Boolean((d.reliability as Record<string, unknown> | undefined)?.isOnline)
  ).length;
  const pendingPhonesCount = devices.filter((d) => String(d.status) === 'PENDING_APPROVAL').length;
  const revokedPhonesCount = devices.filter((d) => String(d.status) === 'REVOKED').length;

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; count?: number; neutralCount?: boolean }> = [
    { id: 'overview', label: 'Overview', icon: <Activity className="w-4 h-4 shrink-0" /> },
    { id: 'verifications', label: 'Needs Review', icon: <CheckCircle2 className="w-4 h-4 shrink-0" />, count: pendingCount },
    { id: 'invoices', label: 'Payment Requests', icon: <FileText className="w-4 h-4 shrink-0" /> },
    { id: 'demo', label: 'Website Demo', icon: <Globe className="w-4 h-4 shrink-0" /> },
    { id: 'transactions', label: 'Received SMS & Txns', icon: <Wallet className="w-4 h-4 shrink-0" /> },
    { id: 'tenants', label: 'Shops & Numbers', icon: <Building2 className="w-4 h-4 shrink-0" /> },
    { id: 'devices', label: 'Android Phones & API', icon: <Smartphone className="w-4 h-4 shrink-0" />, count: totalPhonesCount, neutralCount: true },
    { id: 'security', label: 'Alerts & History', icon: <ShieldAlert className="w-4 h-4 shrink-0" />, count: openAlertCount },
  ];

  const activeTabLabel = navItems.find((n) => n.id === tab)?.label || 'Overview';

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

  const sidebarContent = (
    <>
      <div className="h-14 px-5 border-b border-slate-200 flex items-center justify-between">
        <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
          Dhroon PayLedger
        </span>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation menu"
          className="md:hidden p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
        {navItems.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => selectTab(item.id)}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </span>
              {typeof item.count === 'number' && item.count > 0 && (
                <span
                  className={`text-xs font-mono tabular-nums shrink-0 ${
                    active
                      ? 'text-slate-200'
                      : item.neutralCount
                      ? 'text-slate-500 font-semibold'
                      : 'text-amber-700 font-semibold'
                  }`}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200 space-y-2">
        <div className="text-xs font-medium text-slate-900 truncate">{user.fullName}</div>
        <div className="text-xs text-slate-500 truncate">
          {user.isSuperAdmin ? 'Main Administrator' : user.roles.map((r) => r.roleName).join(', ')}
        </div>
        <button
          onClick={handleLogout}
          className="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-60 shrink-0 bg-white border-r border-slate-200 flex-col">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-50 w-64 max-w-[80vw] bg-white border-r border-slate-200 flex flex-col h-full">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 bg-white border-b border-slate-200 px-4 md:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open menu"
              className="md:hidden p-1.5 text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm text-slate-500 whitespace-nowrap truncate">
              <span className="hidden sm:inline">PayLedger</span>
              <span className="hidden sm:inline mx-2 text-slate-300">/</span>
              <span className="font-medium text-slate-900">{activeTabLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <select
              value={selectedBusinessId}
              onChange={(e) => setSelectedBusinessId(e.target.value)}
              aria-label="Filter by shop or business"
              className="max-w-36 sm:max-w-52 px-2.5 sm:px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-slate-900"
            >
              <option value="">All Shops</option>
              {businesses.map((b) => (
                <option key={String(b.id)} value={String(b.id)}>
                  {String(b.name)}
                </option>
              ))}
            </select>

            <button
              onClick={() => loadWorkspace()}
              disabled={loading}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 md:p-6 max-w-7xl w-full mx-auto space-y-6">
          {feedback && (
            <div
              className={`px-4 py-3 text-xs rounded-lg border flex items-center justify-between gap-4 ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <span>{feedback.text}</span>
              <button
                onClick={() => setFeedback(null)}
                className="text-xs font-medium underline shrink-0 cursor-pointer"
              >
                Close
              </button>
            </div>
          )}

          {/* OVERVIEW TAB */}
          {tab === 'overview' && (
            <div className="space-y-6">
              {/* Summary KPIs */}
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
                    onClick={() => selectTab('invoices')}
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
                    onClick={() => selectTab('verifications')}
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
                    onClick={() => selectTab('devices')}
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
                    onClick={() => selectTab('security')}
                    className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer whitespace-nowrap"
                  >
                    <span>Check alerts</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Quick Setup Guide */}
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
                        onClick={() => selectTab(s.target)}
                        className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>{s.cta}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Payments by Provider */}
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
          )}

          {/* MANUAL VERIFICATION QUEUE */}
          {tab === 'verifications' && (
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
          )}

          {/* PAYMENT REQUESTS / INVOICES TAB */}
          {tab === 'invoices' && (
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
                      <th className="py-2.5 px-4 font-medium">Order & Shop</th>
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
                              {inv.provider_code
                                ? String(inv.provider_code)
                                : 'Customer Choice'}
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
                                  onClick={() => openHostedCheckout(refStr)}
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
                                    setFeedback({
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
          )}

          {/* TRANSACTIONS & SMS PARSER TAB */}
          {tab === 'transactions' && (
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
                    onClick={() => selectTab('tenants')}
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
          )}

          {/* SHOPS & RECEIVING NUMBERS TAB */}
          {tab === 'tenants' && (
            <div className="space-y-6">
              {user.isSuperAdmin && (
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
                        onClick={() => selectTab('devices')}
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
                                  {linkedDevOnline !== null && (
                                    <StatusLabel status={linkedDevOnline ? 'ONLINE' : 'OFFLINE'} />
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
          )}

          {/* ANDROID PHONES & EXTERNAL API TAB */}
          {tab === 'devices' && (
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
                          setFeedback({ type: 'ok', text: 'Pairing code copied.' });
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
                        onClick={() => setIntegrationApiModalOpen(true)}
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
                                  onClick={() => selectTab('tenants')}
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
                                  onClick={() => selectTab('transactions')}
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
                    <h3 className="text-sm font-semibold text-slate-900">Connected Websites & Apps</h3>
                    <p className="text-xs text-slate-500">
                      External websites using API keys and webhook notifications.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIntegrationApiModalOpen(true)}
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

              {/* Collapsible Website & Android Integration Guides */}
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
          )}

          {/* ALERTS & ACTIVITY HISTORY TAB */}
          {tab === 'security' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h2 className="text-sm font-semibold text-slate-900">Security & Offline Alerts</h2>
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
          )}

          {/* WEBSITE CHECKOUT DEMO TAB */}
          {tab === 'demo' && (
            <WebsiteCheckoutDemo
              authToken={token}
              businesses={businesses}
              accounts={accounts}
              onOpenRealCheckout={openHostedCheckout}
            />
          )}
        </main>
      </div>

      <IntegrationApiDocsModal
        open={integrationApiModalOpen}
        onClose={() => setIntegrationApiModalOpen(false)}
        apiKeyHint={issuedIntegrationCreds?.apiKey}
        webhookSecretHint={issuedIntegrationCreds?.webhookSecret}
      />
    </div>
  );
}
