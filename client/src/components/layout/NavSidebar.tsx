import { NavLink } from 'react-router-dom';
import type { HealthResponse } from '@paypilot/shared';

interface NavSidebarProps {
  health: HealthResponse | null;
  healthError: string | null;
  onRefreshHealth: () => void;
  onOpenReset: () => void;
}

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/upload', label: 'Process Invoice', end: false },
  { to: '/runs', label: 'Invoice History', end: false },
  { to: '/reference', label: 'Vendors & POs', end: false },
] as const;

export function NavSidebar({
  health,
  healthError,
  onRefreshHealth,
  onOpenReset,
}: NavSidebarProps) {
  return (
    <aside className="flex w-full flex-col border-b border-slate-200 bg-white lg:w-64 lg:shrink-0 lg:border-r lg:border-b-0">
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

      <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-3.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-slate-600">System Health</span>
          <button
            type="button"
            onClick={onRefreshHealth}
            className="text-[11px] font-medium text-indigo-700 hover:text-indigo-900"
          >
            Refresh
          </button>
        </div>

        {healthError ? (
          <p className="mt-1.5 text-[11px] text-rose-700">{healthError}</p>
        ) : health ? (
          <div className="mt-2 space-y-1 text-[11px] text-slate-600">
            <div className="flex items-center justify-between">
              <span>Database</span>
              <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden="true" />
                {health.ok ? 'Online' : 'Degraded'} ({health.wal ? 'WAL' : 'std'})
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Primary Model</span>
              <span className="font-mono text-slate-800">{health.models.primary}</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Fallback</span>
              <span className="font-mono text-slate-800">{health.models.fallback}</span>
            </div>
          </div>
        ) : (
          <p className="mt-1.5 text-[11px] text-slate-400">Checking backend…</p>
        )}

        <button
          type="button"
          onClick={onOpenReset}
          className="mt-3 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
        >
          Reset demo data
        </button>
      </div>
    </aside>
  );
}
