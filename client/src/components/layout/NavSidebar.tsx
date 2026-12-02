import { useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import type { HealthResponse } from '@volt/shared';
import { BrandLogo } from '../common/BrandLogo';

interface NavSidebarProps {
  health: HealthResponse | null;
  healthError: string | null;
  requiresSecret?: boolean;
  locking?: boolean;
  onRefreshHealth: () => void;
  onOpenSettings: () => void;
  onOpenReset: () => void;
  onLock?: () => void;
  onNavigate?: () => void;
}

type NavGroupKey = 'operations' | 'directory';

const OPERATIONS_NAV_ITEMS = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/upload', label: 'Process Invoice', end: false },
  { to: '/runs', label: 'Invoice History', end: false },
] as const;

const DIRECTORY_NAV_ITEMS = [
  { to: '/vendors', label: 'Vendors', end: false },
  { to: '/purchase-orders', label: 'Purchase Orders', end: false },
] as const;

const NAV_GROUPS: ReadonlyArray<{
  key: NavGroupKey;
  label: string;
  items: ReadonlyArray<{ to: string; label: string; end: boolean }>;
}> = [
  { key: 'operations', label: 'Operations', items: OPERATIONS_NAV_ITEMS },
  { key: 'directory', label: 'Reference Directory', items: DIRECTORY_NAV_ITEMS },
];

function resolveRouteGroup(pathname: string): NavGroupKey | null {
  if (
    pathname === '/vendors' ||
    pathname === '/purchase-orders' ||
    pathname === '/reference'
  ) {
    return 'directory';
  }
  if (pathname === '/' || pathname === '/upload' || pathname.startsWith('/runs')) {
    return 'operations';
  }
  return null;
}

function navLinkClassName({ isActive }: { isActive: boolean }): string {
  return `flex items-center justify-between rounded-md border-l-2 px-3 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
    isActive
      ? 'border-blue-600 bg-white font-semibold text-blue-700 shadow-xs'
      : 'border-transparent font-medium text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
  }`;
}

export function NavSidebar({
  health,
  healthError,
  requiresSecret = false,
  locking = false,
  onRefreshHealth,
  onOpenSettings,
  onOpenReset,
  onLock,
  onNavigate,
}: NavSidebarProps) {
  const { pathname } = useLocation();
  const activeGroup = resolveRouteGroup(pathname);
  const [trackedGroup, setTrackedGroup] = useState<NavGroupKey | null>(activeGroup);
  const [openGroups, setOpenGroups] = useState<Record<NavGroupKey, boolean>>(() => ({
    operations: activeGroup !== 'directory',
    directory: activeGroup === 'directory',
  }));

  if (activeGroup !== trackedGroup) {
    setTrackedGroup(activeGroup);
    if (activeGroup) {
      setOpenGroups((prev) => (prev[activeGroup] ? prev : { ...prev, [activeGroup]: true }));
    }
  }

  const toggleGroup = (key: NavGroupKey) => {
    setOpenGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <aside className="flex w-full flex-col border-b border-slate-200 bg-slate-100 lg:sticky lg:top-0 lg:h-dvh lg:w-64 lg:shrink-0 lg:self-start lg:overflow-y-auto lg:border-r lg:border-b-0">
      <div className="border-b border-slate-200 px-3 py-2.5">
        <Link
          to="/"
          onClick={onNavigate}
          aria-label="VOLT Dashboard"
          className="flex items-center gap-3 rounded-lg px-2 py-1.5 no-underline transition-colors hover:bg-slate-200/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <BrandLogo />
          <div className="min-w-0">
            <p className="text-sm font-semibold tracking-tight text-slate-900">VOLT</p>
            <p className="text-xs text-slate-500">Vendor Operations &amp; Ledger Tracker</p>
          </div>
        </Link>
      </div>

      <nav
        className="flex flex-col gap-3 px-3 py-4 lg:flex-1"
        aria-label="Main navigation"
      >
        {NAV_GROUPS.map((group) => {
          const isOpen = openGroups[group.key];
          return (
            <div key={group.key}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleGroup(group.key)}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-semibold uppercase tracking-wider text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <span>{group.label}</span>
                <svg
                  className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-150 ${
                    isOpen ? 'rotate-90 text-slate-600' : ''
                  }`}
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    fillRule="evenodd"
                    d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                    clipRule="evenodd"
                  />
                </svg>
              </button>

              {isOpen ? (
                <div className="mt-1 ml-3 space-y-0.5 border-l border-slate-200 pl-2.5">
                  {group.items.map((item) => (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.end}
                      onClick={onNavigate}
                      className={navLinkClassName}
                    >
                      <span>{item.label}</span>
                    </NavLink>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </nav>

      <div className="border-t border-slate-200 bg-slate-200/55 px-4 py-4">
        <div className="flex items-center justify-between gap-2 text-xs">
          {healthError ? (
            <span
              className="inline-flex items-center gap-1.5 font-medium text-rose-700"
              title={healthError}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-rose-600" aria-hidden="true" />
              Offline
            </span>
          ) : health ? (
            <span className="inline-flex items-center gap-1.5 text-slate-600">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  health.ok ? 'bg-emerald-600' : 'bg-amber-500'
                }`}
                aria-hidden="true"
              />
              {health.ok ? 'Connected' : 'Service degraded'}
            </span>
          ) : (
            <span className="text-slate-400">Connecting…</span>
          )}

          {healthError || (health && !health.ok) ? (
            <button
              type="button"
              onClick={onRefreshHealth}
              className="rounded text-xs font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Retry
            </button>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-3 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          Rules &amp; Thresholds
        </button>

        <button
          type="button"
          onClick={onOpenReset}
          className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          Reset demo data
        </button>

        {requiresSecret && onLock ? (
          <button
            type="button"
            disabled={locking}
            onClick={onLock}
            className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
          >
            {locking ? 'Locking…' : 'Lock workspace'}
          </button>
        ) : null}
      </div>
    </aside>
  );
}
