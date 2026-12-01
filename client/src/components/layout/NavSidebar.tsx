import { NavLink } from 'react-router-dom';
import type { HealthResponse } from '@paypilot/shared';

interface NavSidebarProps {
  health: HealthResponse | null;
  healthError: string | null;
  requiresSecret?: boolean;
  locking?: boolean;
  onRefreshHealth: () => void;
  onOpenReset: () => void;
  onLock?: () => void;
}

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/upload', label: 'Process invoice', end: false },
  { to: '/runs', label: 'Invoice history', end: false },
  { to: '/vendors', label: 'Vendors', end: false },
  { to: '/purchase-orders', label: 'Purchase orders', end: false },
] as const;

export function NavSidebar({
  health,
  healthError,
  requiresSecret = false,
  locking = false,
  onRefreshHealth,
  onOpenReset,
  onLock,
}: NavSidebarProps) {
  return (
    <aside className="flex w-full flex-col border-b border-slate-200 bg-white lg:sticky lg:top-0 lg:h-screen lg:w-64 lg:shrink-0 lg:self-start lg:overflow-y-auto lg:border-r lg:border-b-0">
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-slate-900 text-xs font-bold tracking-tight text-white">
            PP
          </div>
          <div>
            <p className="text-sm font-semibold tracking-tight text-slate-900">PayPilot</p>
            <p className="text-[11px] text-slate-500">Meridian Ops Inc. · USD AP</p>
          </div>
        </div>
      </div>

      <nav className="flex flex-wrap gap-1 px-3 py-3 lg:flex-1 lg:flex-col lg:space-y-1 lg:gap-0" aria-label="Main navigation">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              `flex items-center justify-between rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`
            }
          >
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>

      <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-3.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          {healthError ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-rose-700" title={healthError}>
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
              className="text-[11px] font-medium text-indigo-700 hover:text-indigo-900"
            >
              Retry
            </button>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onOpenReset}
          className="mt-2.5 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
        >
          Reset demo data
        </button>

        {requiresSecret && onLock ? (
          <button
            type="button"
            disabled={locking}
            onClick={onLock}
            className="mt-2 w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
          >
            {locking ? 'Locking…' : 'Lock workspace'}
          </button>
        ) : null}
      </div>
    </aside>
  );
}
