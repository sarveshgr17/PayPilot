import { DecisionSchema, RunStatusSchema, type Decision, type RunStatus, type Vendor } from '@paypilot/shared';

export interface HistoryFiltersValue {
  search: string;
  decision: Decision | '';
  status: RunStatus | '';
  vendor: string;
  dateFrom: string;
  dateTo: string;
  pageSize: number;
}

interface RunsFilterBarProps {
  value: HistoryFiltersValue;
  vendors: ReadonlyArray<Vendor>;
  onChange: (next: HistoryFiltersValue) => void;
  onReset: () => void;
}

export function RunsFilterBar({
  value,
  vendors,
  onChange,
  onReset,
}: RunsFilterBarProps) {
  const hasActiveFilters =
    value.search !== '' ||
    value.decision !== '' ||
    value.status !== '' ||
    value.vendor !== '' ||
    value.dateFrom !== '' ||
    value.dateTo !== '';

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="sm:col-span-2">
          <label
            htmlFor="history-search"
            className="block text-[11px] font-medium text-slate-600"
          >
            Search (Invoice #, PO #, Vendor, File, Run ID)
          </label>
          <input
            id="history-search"
            type="search"
            value={value.search}
            onChange={(e) => onChange({ ...value, search: e.target.value })}
            placeholder="e.g. NS2026, PO-2026-1004, Northstar…"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div>
          <label
            htmlFor="history-decision"
            className="block text-[11px] font-medium text-slate-600"
          >
            Decision
          </label>
          <select
            id="history-decision"
            value={value.decision}
            onChange={(e) =>
              onChange({ ...value, decision: e.target.value as Decision | '' })
            }
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            <option value="">All Decisions</option>
            {DecisionSchema.options.map((dec) => (
              <option key={dec} value={dec}>
                {dec}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="history-status"
            className="block text-[11px] font-medium text-slate-600"
          >
            Pipeline Status
          </label>
          <select
            id="history-status"
            value={value.status}
            onChange={(e) =>
              onChange({ ...value, status: e.target.value as RunStatus | '' })
            }
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            <option value="">All Statuses</option>
            {RunStatusSchema.options.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="history-vendor"
            className="block text-[11px] font-medium text-slate-600"
          >
            Vendor
          </label>
          <select
            id="history-vendor"
            value={value.vendor}
            onChange={(e) => onChange({ ...value, vendor: e.target.value })}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            <option value="">All Vendors</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} ({v.id})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="history-pagesize"
            className="block text-[11px] font-medium text-slate-600"
          >
            Rows per page
          </label>
          <select
            id="history-pagesize"
            value={String(value.pageSize)}
            onChange={(e) =>
              onChange({ ...value, pageSize: Number(e.target.value) || 20 })
            }
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            <option value="20">20 rows</option>
            <option value="50">50 rows</option>
            <option value="100">100 rows</option>
          </select>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-end justify-between gap-3 border-t border-slate-100 pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label
              htmlFor="history-date-from"
              className="block text-[11px] font-medium text-slate-600"
            >
              Submitted From
            </label>
            <input
              id="history-date-from"
              type="date"
              value={value.dateFrom}
              onChange={(e) => onChange({ ...value, dateFrom: e.target.value })}
              className="mt-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="history-date-to"
              className="block text-[11px] font-medium text-slate-600"
            >
              Submitted To
            </label>
            <input
              id="history-date-to"
              type="date"
              value={value.dateTo}
              onChange={(e) => onChange({ ...value, dateTo: e.target.value })}
              className="mt-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>

        {hasActiveFilters ? (
          <button
            type="button"
            onClick={onReset}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Clear filters
          </button>
        ) : null}
      </div>
    </section>
  );
}
