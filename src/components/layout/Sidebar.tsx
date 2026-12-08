import React from 'react';
import { LogOut, X } from 'lucide-react';
import { AuthUser } from '../auth/AuthGate';
import { NavTab } from '../../lib/dashboardTypes';

export interface NavItem {
  id: NavTab;
  label: string;
  icon: React.ReactNode;
  count?: number;
  neutralCount?: boolean;
}

interface SidebarProps {
  navItems: NavItem[];
  activeTab: NavTab;
  mobileNavOpen: boolean;
  user: AuthUser;
  onSelectTab: (tab: NavTab) => void;
  onCloseMobileNav: () => void;
  onLogout: () => void;
}

export function Sidebar({
  navItems,
  activeTab,
  mobileNavOpen,
  user,
  onSelectTab,
  onCloseMobileNav,
  onLogout,
}: SidebarProps) {
  const sidebarContent = (
    <>
      <div className="h-14 px-5 border-b border-slate-200 flex items-center justify-between">
        <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
          Dhroon PayLedger
        </span>
        <button
          type="button"
          onClick={onCloseMobileNav}
          aria-label="Close navigation menu"
          className="md:hidden p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectTab(item.id)}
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
          onClick={onLogout}
          className="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>
    </>
  );

  return (
    <>
      <aside className="hidden md:flex w-60 shrink-0 bg-white border-r border-slate-200 flex-col">
        {sidebarContent}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 md:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={onCloseMobileNav} />
          <aside className="relative z-50 w-64 max-w-[80vw] bg-white border-r border-slate-200 flex flex-col h-full">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
