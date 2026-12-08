import React, { useEffect, useState } from 'react';
import { Globe, Lock, ShieldCheck } from 'lucide-react';
import { apiFetch, ApiError } from '../../lib/api';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  mfaEnabled: boolean;
  isSuperAdmin: boolean;
  roles: Array<{ roleName: string; businessId: string | null }>;
  permissions: string[];
  businessIds: string[];
}

interface AuthGateProps {
  onAuthenticated: (token: string, user: AuthUser) => void;
  notice?: string | null;
  onOpenDemo?: () => void;
}

export function AuthGate({ onAuthenticated, notice, onOpenDemo }: AuthGateProps) {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [requiresPasscode, setRequiresPasscode] = useState(false);

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [passcode, setPasscode] = useState('');
  const [defaultBusinessName, setDefaultBusinessName] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [needsMfa, setNeedsMfa] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ needsBootstrap: boolean; requiresPasscode: boolean }>('/api/v1/auth/bootstrap-status')
      .then((res) => {
        setNeedsBootstrap(res.needsBootstrap);
        setRequiresPasscode(res.requiresPasscode);
      })
      .catch(() => {
        setError('Unable to reach PayLedger API server');
      })
      .finally(() => setLoadingStatus(false));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (needsBootstrap) {
        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/v1/auth/bootstrap', {
          method: 'POST',
          body: {
            email,
            fullName,
            password,
            passcode: passcode || undefined,
            defaultBusinessName: defaultBusinessName.trim() || undefined,
          },
        });
        onAuthenticated(res.token, res.user);
      } else {
        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/v1/auth/login', {
          method: 'POST',
          body: {
            email,
            password,
            mfaCode: needsMfa ? mfaCode : undefined,
          },
        });
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MFA_REQUIRED') {
        setNeedsMfa(true);
        setError('Enter the 6-digit MFA verification code from your authenticator app.');
      } else {
        setError(err instanceof Error ? err.message : 'Authentication failed');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
            {needsBootstrap ? <ShieldCheck className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
          </div>
          <div>
            <h1 className="text-xl font-semibold text-slate-900">Dhroon PayLedger</h1>
            <p className="text-xs text-slate-500">
              {needsBootstrap
                ? 'First-Time Admin Setup'
                : 'Sign in to manage payments'}
            </p>
          </div>
        </div>

        {loadingStatus ? (
          <div className="space-y-3 py-6">
            <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
            <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
            <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {needsBootstrap && (
              <p className="text-xs text-slate-600 leading-relaxed bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                Welcome! Create your main administrator account to set up your shop, receiving numbers, Android SMS phones, and payment requests.
              </p>
            )}

            {notice && !error && (
              <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5">
                {notice}
              </div>
            )}

            {error && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5">
                {error}
              </div>
            )}

            {needsBootstrap && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Your Full Name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Tariqul Islam"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Email Address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Password {needsBootstrap && '(at least 10 characters)'}
              </label>
              <input
                type="password"
                required
                minLength={needsBootstrap ? 10 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={needsBootstrap ? 'Choose a strong password' : 'Enter your password'}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            {needsBootstrap && requiresPasscode && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Server Setup Passcode
                </label>
                <input
                  type="password"
                  required
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Enter your ADMIN_BOOTSTRAP_PASSCODE"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>
            )}

            {needsBootstrap && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Shop or Business Name (Optional)
                </label>
                <input
                  type="text"
                  value={defaultBusinessName}
                  onChange={(e) => setDefaultBusinessName(e.target.value)}
                  placeholder="e.g. Dhroon Commerce"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>
            )}

            {needsMfa && !needsBootstrap && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  6-Digit Authenticator Code
                </label>
                <input
                  type="text"
                  required
                  pattern="\d{6}"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="123456"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
            >
              {submitting
                ? 'Please wait...'
                : needsBootstrap
                ? 'Create Admin & Open Dashboard'
                : 'Sign In'}
            </button>
          </form>
        )}

        {onOpenDemo && (
          <div className="mt-6 pt-5 border-t border-slate-200 text-center space-y-2">
            <p className="text-xs text-slate-500">
              Want to see how customer checkout looks on a website?
            </p>
            <button
              type="button"
              onClick={onOpenDemo}
              className="w-full py-2 px-4 inline-flex items-center justify-center gap-2 text-xs font-medium text-slate-800 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200/70 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>Preview Website Checkout Demo</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
