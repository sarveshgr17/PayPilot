import { Link, NavLink } from 'react-router-dom';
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
  key: 'operations' | 'directory';
  label: string;
  items: ReadonlyArray<{ to: string; label: string; end: boolean }>;
}> = [
  { key: 'operations', label: 'Operations', items: OPERATIONS_NAV_ITEMS },
  { key: 'directory', label: 'Reference Directory', items: DIRECTORY_NAV_ITEMS },
];

function navLinkClassName({ isActive }: { isActive: boolean }): string {
  return `flex items-center justify-between rounded-md border-l-2 px-3 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 ${
    isActive
      ? 'border-sky-600 bg-white font-semibold text-sky-700 shadow-xs'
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
  return (
    <aside className="flex w-full flex-col border-b border-slate-200 bg-slate-100 lg:sticky lg:top-0 lg:h-dvh lg:w-64 lg:shrink-0 lg:self-start lg:overflow-y-auto lg:border-r lg:border-b-0">
      <div className="border-b border-slate-200 px-4 py-3.5">
        <Link
          to="/"
          onClick={onNavigate}
          aria-label="VOLT Dashboard"
          className="-mx-1.5 flex flex-col items-start rounded-lg px-1.5 py-1.5 no-underline transition-colors hover:bg-slate-200/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
        >
          <BrandLogo showSubtitle />
        </Link>
      </div>

      <nav
        className="flex flex-col gap-3 px-3 py-4 lg:flex-1"
        aria-label="Main navigation"
      >
        {NAV_GROUPS.map((group) => (
          <div key={group.key}>
            <p className="px-2.5 py-2 text-xs font-semibold uppercase tracking-wider text-slate-600">
              {group.label}
            </p>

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
          </div>
        ))}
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
              className="rounded text-xs font-medium text-sky-700 hover:text-sky-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
            >
              Retry
            </button>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-3 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
        >
          Rules &amp; Thresholds
        </button>

        <button
          type="button"
          onClick={onOpenReset}
          className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
        >
          Reset demo data
        </button>

        {requiresSecret && onLock ? (
          <button
            type="button"
            disabled={locking}
            onClick={onLock}
            className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 disabled:opacity-50"
          >
            {locking ? 'Locking…' : 'Lock workspace'}
          </button>
        ) : null}
      </div>
    </aside>
  );
}
