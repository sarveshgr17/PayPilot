import { useState } from 'react';
import {
  DecisionSchema,
  RunStatusSchema,
  type Decision,
  type RunStatus,
  type Vendor,
} from '@paypilot/shared';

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

const RUN_STATUS_LABELS: Readonly<Record<RunStatus, string>> = {
  queued: 'Queued',
  running: 'Processing',
  completed: 'Completed',
  failed: 'System error',
};

export function RunsFilterBar({
  value,
  vendors,
  onChange,
  onReset,
}: RunsFilterBarProps) {
  const hasSecondaryFilters =
    value.status !== '' ||
    value.dateFrom !== '' ||
    value.dateTo !== '' ||
    value.pageSize !== 20;

  const [expandedOverride, setExpandedOverride] = useState<{
    baseHasSecondary: boolean;
    open: boolean;
  } | null>(null);
  const showMore =
    expandedOverride && expandedOverride.baseHasSecondary === hasSecondaryFilters
      ? expandedOverride.open
      : hasSecondaryFilters;

  const hasActiveFilters =
    value.search !== '' ||
    value.decision !== '' ||
    value.status !== '' ||
    value.vendor !== '' ||
    value.dateFrom !== '' ||
    value.dateTo !== '';

  const secondaryCount =
    (value.status !== '' ? 1 : 0) +
    (value.dateFrom !== '' ? 1 : 0) +
    (value.dateTo !== '' ? 1 : 0);

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
        <div className="flex-1">
          <label
            htmlFor="history-search"
            className="block text-[11px] font-medium text-slate-600"
          >
            Search
          </label>
          <input
            id="history-search"
            type="search"
            value={value.search}
            onChange={(e) => onChange({ ...value, search: e.target.value })}
            placeholder="Invoice #, PO #, vendor, or file…"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:items-end">
          <div className="lg:w-44">
            <label
              htmlFor="history-decision"
              className="block text-[11px] font-medium text-slate-600"
            >
              Outcome
            </label>
            <select
              id="history-decision"
              value={value.decision}
              onChange={(e) =>
                onChange({ ...value, decision: e.target.value as Decision | '' })
              }
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All outcomes</option>
              {DecisionSchema.options.map((dec) => (
                <option key={dec} value={dec}>
                  {dec}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:w-52">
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
              <option value="">All vendors</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-expanded={showMore}
            onClick={() =>
              setExpandedOverride({
                baseHasSecondary: hasSecondaryFilters,
                open: !showMore,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <span>More filters</span>
            {secondaryCount > 0 ? (
              <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                {String(secondaryCount)}
              </span>
            ) : null}
          </button>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={onReset}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>

      {showMore ? (
        <div className="mt-3 grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label
              htmlFor="history-status"
              className="block text-[11px] font-medium text-slate-600"
            >
              Processing status
            </label>
            <select
              id="history-status"
              value={value.status}
              onChange={(e) =>
                onChange({ ...value, status: e.target.value as RunStatus | '' })
              }
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All statuses</option>
              {RunStatusSchema.options.map((st) => (
                <option key={st} value={st}>
                  {RUN_STATUS_LABELS[st]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="history-date-from"
              className="block text-[11px] font-medium text-slate-600"
            >
              From date
            </label>
            <input
              id="history-date-from"
              type="date"
              value={value.dateFrom}
              onChange={(e) => onChange({ ...value, dateFrom: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="history-date-to"
              className="block text-[11px] font-medium text-slate-600"
            >
              To date
            </label>
            <input
              id="history-date-to"
              type="date"
              value={value.dateTo}
              onChange={(e) => onChange({ ...value, dateTo: e.target.value })}
              className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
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
      ) : null}
    </section>
  );
}
