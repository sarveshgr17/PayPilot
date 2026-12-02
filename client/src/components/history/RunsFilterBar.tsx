import { useState } from 'react';
import {
  RunStatusSchema,
  type Decision,
  type RunStatus,
  type Vendor,
} from '@volt/shared';
import { DatePickerInput } from '../common/DatePickerInput';

export type HistoryDecisionFilter = Decision | 'needs_attention';
export type HistoryQueueTab = 'all' | 'needs_attention' | 'Approve' | 'Reject';

export interface HistoryQueueCounts {
  all: number;
  needsAttention: number;
  approved: number;
  rejected: number;
}

export interface HistoryFiltersValue {
  search: string;
  decision: HistoryDecisionFilter | '';
  status: RunStatus | '';
  vendor: string;
  dateFrom: string;
  dateTo: string;
}

interface RunsFilterBarProps {
  value: HistoryFiltersValue;
  vendors: ReadonlyArray<Vendor>;
  counts: HistoryQueueCounts | null;
  onChange: (next: HistoryFiltersValue) => void;
  onReset: () => void;
}

const RUN_STATUS_LABELS: Readonly<Record<RunStatus, string>> = {
  queued: 'Queued',
  running: 'Processing',
  completed: 'Completed',
  failed: 'System error',
};

function resolveActiveQueueTab(decision: HistoryFiltersValue['decision']): HistoryQueueTab | null {
  if (decision === '') return 'all';
  if (decision === 'needs_attention' || decision === 'Approve' || decision === 'Reject') {
    return decision;
  }
  return null;
}

export function RunsFilterBar({
  value,
  vendors,
  counts,
  onChange,
  onReset,
}: RunsFilterBarProps) {
  const hasSecondaryFilters =
    value.status !== '' || value.dateFrom !== '' || value.dateTo !== '';

  const [expandedOverride, setExpandedOverride] = useState<{
    baseHasSecondary: boolean;
    open: boolean;
  } | null>(null);
  const showMore =
    expandedOverride && expandedOverride.baseHasSecondary === hasSecondaryFilters
      ? expandedOverride.open
      : hasSecondaryFilters;

  const activeTab = resolveActiveQueueTab(value.decision);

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

  const queueTabs: ReadonlyArray<{
    id: HistoryQueueTab;
    decision: HistoryFiltersValue['decision'];
    label: string;
    count: number | null;
    isUrgent?: boolean;
  }> = [
    { id: 'all', decision: '', label: 'All', count: counts ? counts.all : null },
    {
      id: 'needs_attention',
      decision: 'needs_attention',
      label: 'Needs attention',
      count: counts ? counts.needsAttention : null,
      isUrgent: Boolean(counts && counts.needsAttention > 0),
    },
    { id: 'Approve', decision: 'Approve', label: 'Approved', count: counts ? counts.approved : null },
    { id: 'Reject', decision: 'Reject', label: 'Rejected', count: counts ? counts.rejected : null },
  ];

  return (
    <div className="space-y-3 overflow-visible">
      {/* Work-queue navigation tabs */}
      <div
        role="tablist"
        aria-label="Invoice history queues"
        className="flex items-center gap-1 overflow-x-auto border-b border-slate-200"
      >
        {queueTabs.map((tab) => {
          const isActive = activeTab === tab.id;
          const badgeClass = tab.isUrgent
            ? 'bg-amber-100 text-amber-800'
            : isActive
              ? 'bg-blue-50 text-blue-700'
              : 'bg-slate-200/70 text-slate-600';

          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onChange({ ...value, decision: tab.decision })}
              className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                isActive
                  ? 'border-blue-600 font-semibold text-blue-700'
                  : 'border-transparent font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== null ? (
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${badgeClass}`}
                >
                  {String(tab.count)}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Compact secondary filter toolbar */}
      <section
        aria-label="Filter invoice history"
        className="overflow-visible rounded-xl border border-slate-200 bg-white p-3.5 shadow-[0_1px_2px_rgba(17,24,39,0.04)]"
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="flex-1">
            <label
              htmlFor="history-search"
              className="block text-[13px] font-medium text-slate-700"
            >
              Search
            </label>
            <div className="relative mt-1.5">
              <input
                id="history-search"
                type="search"
                value={value.search}
                onChange={(e) => onChange({ ...value, search: e.target.value })}
                placeholder="Invoice #, PO #, vendor, or file…"
                className="w-full rounded-md border border-slate-300 bg-white py-2 pr-8 pl-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 [&::-webkit-search-cancel-button]:appearance-none"
              />
              {value.search ? (
                <button
                  type="button"
                  aria-label="Clear invoice search"
                  onClick={() => onChange({ ...value, search: '' })}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded px-1 text-sm font-medium text-slate-400 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  ×
                </button>
              ) : null}
            </div>
          </div>

          <div className="lg:w-56">
            <label
              htmlFor="history-vendor"
              className="block text-[13px] font-medium text-slate-700"
            >
              Vendor
            </label>
            <select
              id="history-vendor"
              value={value.vendor}
              onChange={(e) => onChange({ ...value, vendor: e.target.value })}
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            >
              <option value="">All vendors</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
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
              className={`inline-flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                secondaryCount > 0
                  ? 'border-blue-300 bg-blue-50/70 text-blue-700 hover:bg-blue-50'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span>{showMore ? 'Less filters' : 'More filters'}</span>
              {secondaryCount > 0 ? (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-800">
                  {String(secondaryCount)}
                </span>
              ) : null}
            </button>

            {hasActiveFilters ? (
              <button
                type="button"
                onClick={onReset}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Reset
              </button>
            ) : null}
          </div>
        </div>

        {showMore ? (
          <div className="mt-4 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="history-status"
                className="block text-[13px] font-medium text-slate-700"
              >
                Processing status
              </label>
              <select
                id="history-status"
                value={value.status}
                onChange={(e) =>
                  onChange({ ...value, status: e.target.value as RunStatus | '' })
                }
                className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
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
                className="block text-[13px] font-medium text-slate-700"
              >
                From date
              </label>
              <div className="mt-1.5">
                <DatePickerInput
                  id="history-date-from"
                  value={value.dateFrom}
                  onChange={(dateFrom) => onChange({ ...value, dateFrom })}
                  placeholder="Start date"
                  ariaLabel="From date"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="history-date-to"
                className="block text-[13px] font-medium text-slate-700"
              >
                To date
              </label>
              <div className="mt-1.5">
                <DatePickerInput
                  id="history-date-to"
                  value={value.dateTo}
                  onChange={(dateTo) => onChange({ ...value, dateTo })}
                  placeholder="End date"
                  ariaLabel="To date"
                />
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
