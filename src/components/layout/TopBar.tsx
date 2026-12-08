import React from 'react';
import { Menu, RefreshCw } from 'lucide-react';

interface TopBarProps {
  activeTabLabel: string;
  businesses: Array<Record<string, unknown>>;
  selectedBusinessId: string;
  loading: boolean;
  onOpenMobileNav: () => void;
  onChangeBusiness: (bizId: string) => void;
  onRefresh: () => void;
}

export function TopBar({
  activeTabLabel,
  businesses,
  selectedBusinessId,
  loading,
  onOpenMobileNav,
  onChangeBusiness,
  onRefresh,
}: TopBarProps) {
  return (
    <header className="h-14 bg-white border-b border-slate-200 px-4 md:px-6 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileNav}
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
          onChange={(e) => onChangeBusiness(e.target.value)}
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
          onClick={onRefresh}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span className="hidden sm:inline">Refresh</span>
        </button>
      </div>
    </header>
  );
}
