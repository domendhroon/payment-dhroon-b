import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  CheckCircle2,
  FileText,
  Globe,
  ShieldAlert,
  Smartphone,
  Wallet,
} from 'lucide-react';
import { AuthGate, AuthUser } from './components/auth/AuthGate';
import { HostedCheckoutPage } from './components/checkout/HostedCheckoutPage';
import { WebsiteCheckoutDemo } from './components/demo/WebsiteCheckoutDemo';
import { IntegrationApiDocsModal } from './components/docs/IntegrationApiDocsModal';
import { Sidebar, NavItem } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { OverviewTab } from './components/dashboard/OverviewTab';
import { VerificationsTab } from './components/dashboard/VerificationsTab';
import { InvoicesTab } from './components/dashboard/InvoicesTab';
import { TransactionsTab } from './components/dashboard/TransactionsTab';
import { ReceivingAccountsTab } from './components/dashboard/ReceivingAccountsTab';
import { DevicesAndApiTab } from './components/dashboard/DevicesAndApiTab';
import { SecurityTab } from './components/dashboard/SecurityTab';
import { ApiError, apiFetch } from './lib/api';
import {
  DashboardStats,
  FeedbackMessage,
  NavTab,
  parseCheckoutRoute,
} from './lib/dashboardTypes';

export default function App() {
  const [checkoutRoute, setCheckoutRoute] = useState(() => parseCheckoutRoute());
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [tab, setTab] = useState<NavTab>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedBusinessId, setSelectedBusinessId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackMessage | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [businesses, setBusinesses] = useState<Array<Record<string, unknown>>>([]);
  const [providers, setProviders] = useState<Array<Record<string, unknown>>>([]);
  const [accounts, setAccounts] = useState<Array<Record<string, unknown>>>([]);
  const [invoices, setInvoices] = useState<Array<Record<string, unknown>>>([]);
  const [transactions, setTransactions] = useState<Array<Record<string, unknown>>>([]);
  const [smsEvents, setSmsEvents] = useState<Array<Record<string, unknown>>>([]);
  const [pendingVerifications, setPendingVerifications] = useState<Array<Record<string, unknown>>>([]);
  const [devices, setDevices] = useState<Array<Record<string, unknown>>>([]);
  const [pairingTokens, setPairingTokens] = useState<Array<Record<string, unknown>>>([]);
  const [integrations, setIntegrations] = useState<Array<Record<string, unknown>>>([]);
  const [deliveries, setDeliveries] = useState<Array<Record<string, unknown>>>([]);
  const [alerts, setAlerts] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [reconciliation, setReconciliation] = useState<Array<Record<string, unknown>>>([]);

  const [issuedPairingToken, setIssuedPairingToken] = useState<string | null>(null);
  const [issuedIntegrationCreds, setIssuedIntegrationCreds] = useState<{
    apiKey: string;
    webhookSecret: string;
  } | null>(null);
  const [integrationApiModalOpen, setIntegrationApiModalOpen] = useState(false);

  useEffect(() => {
    const onPopState = () => setCheckoutRoute(parseCheckoutRoute());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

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
    } catch (err) {
      handleApiError(err, 'Unable to load dashboard data');
    } finally {
      setLoading(false);
    }
  }, [token, selectedBusinessId, handleApiError]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  function openHostedCheckout(invoiceRef: string) {
    window.history.pushState({}, '', `/pay/${encodeURIComponent(invoiceRef)}`);
    setCheckoutRoute({ invoiceRef, returnUrl: null, isDemo: false });
  }

  function closeHostedCheckout() {
    window.history.pushState({}, '', '/');
    setCheckoutRoute({ invoiceRef: null, returnUrl: null, isDemo: false });
    if (token) loadWorkspace();
  }

  function openPublicDemo() {
    window.history.pushState({}, '', '/demo');
    setCheckoutRoute({ invoiceRef: null, returnUrl: null, isDemo: true });
  }

  function closePublicDemo() {
    window.history.pushState({}, '', '/');
    setCheckoutRoute({ invoiceRef: null, returnUrl: null, isDemo: false });
  }

  function selectTab(nextTab: NavTab) {
    setTab(nextTab);
    setMobileNavOpen(false);
  }

  async function handleLogout() {
    if (token) {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', token }).catch(() => {});
    }
    setToken(null);
    setUser(null);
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

  const navItems: NavItem[] = [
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

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      <Sidebar
        navItems={navItems}
        activeTab={tab}
        mobileNavOpen={mobileNavOpen}
        user={user}
        onSelectTab={selectTab}
        onCloseMobileNav={() => setMobileNavOpen(false)}
        onLogout={handleLogout}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activeTabLabel={activeTabLabel}
          businesses={businesses}
          selectedBusinessId={selectedBusinessId}
          loading={loading}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onChangeBusiness={setSelectedBusinessId}
          onRefresh={loadWorkspace}
        />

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

          {tab === 'overview' && (
            <OverviewTab
              stats={stats}
              businesses={businesses}
              accounts={accounts}
              providers={providers}
              reconciliation={reconciliation}
              pendingCount={pendingCount}
              totalPhonesCount={totalPhonesCount}
              onlinePhonesCount={onlinePhonesCount}
              offlinePhonesCount={offlinePhonesCount}
              pendingPhonesCount={pendingPhonesCount}
              revokedPhonesCount={revokedPhonesCount}
              onSelectTab={selectTab}
            />
          )}

          {tab === 'verifications' && (
            <VerificationsTab
              token={token}
              pendingVerifications={pendingVerifications}
              onRefreshWorkspace={loadWorkspace}
              onFeedback={setFeedback}
              onApiError={handleApiError}
            />
          )}

          {tab === 'invoices' && (
            <InvoicesTab
              token={token}
              selectedBusinessId={selectedBusinessId}
              businesses={businesses}
              providers={providers}
              invoices={invoices}
              onOpenHostedCheckout={openHostedCheckout}
              onRefreshWorkspace={loadWorkspace}
              onFeedback={setFeedback}
              onApiError={handleApiError}
            />
          )}

          {tab === 'transactions' && (
            <TransactionsTab
              token={token}
              transactions={transactions}
              smsEvents={smsEvents}
              onSelectTab={selectTab}
              onApiError={handleApiError}
            />
          )}

          {tab === 'tenants' && (
            <ReceivingAccountsTab
              token={token}
              isSuperAdmin={user.isSuperAdmin}
              selectedBusinessId={selectedBusinessId}
              businesses={businesses}
              providers={providers}
              accounts={accounts}
              devices={devices}
              totalPhonesCount={totalPhonesCount}
              onSelectTab={selectTab}
              onRefreshWorkspace={loadWorkspace}
              onFeedback={setFeedback}
              onApiError={handleApiError}
            />
          )}

          {tab === 'devices' && (
            <DevicesAndApiTab
              token={token}
              selectedBusinessId={selectedBusinessId}
              businesses={businesses}
              accounts={accounts}
              devices={devices}
              pairingTokens={pairingTokens}
              integrations={integrations}
              deliveries={deliveries}
              totalPhonesCount={totalPhonesCount}
              onlinePhonesCount={onlinePhonesCount}
              offlinePhonesCount={offlinePhonesCount}
              pendingPhonesCount={pendingPhonesCount}
              revokedPhonesCount={revokedPhonesCount}
              issuedPairingToken={issuedPairingToken}
              issuedIntegrationCreds={issuedIntegrationCreds}
              onIssuedPairingToken={setIssuedPairingToken}
              onIssuedIntegrationCreds={setIssuedIntegrationCreds}
              onOpenApiModal={() => setIntegrationApiModalOpen(true)}
              onSelectTab={selectTab}
              onRefreshWorkspace={loadWorkspace}
              onFeedback={setFeedback}
              onApiError={handleApiError}
            />
          )}

          {tab === 'security' && (
            <SecurityTab
              token={token}
              alerts={alerts}
              auditLogs={auditLogs}
              onRefreshWorkspace={loadWorkspace}
              onFeedback={setFeedback}
              onApiError={handleApiError}
            />
          )}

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
