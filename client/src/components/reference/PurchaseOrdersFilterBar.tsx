import { useState } from 'react';
import type { PoBillingFilter, PoQueueTab } from '../../lib/format';
import { DatePickerInput } from '../common/DatePickerInput';

export interface PurchaseOrdersFiltersValue {
  search: string;
  billing: PoBillingFilter;
  validFrom: string;
  validUntil: string;
}

export interface PoQueueCounts {
  all: number;
  open: number;
  needsAction: number;
  closed: number;
  hasOverbilled: boolean;
}

interface PurchaseOrdersFilterBarProps {
  activeTab: PoQueueTab;
  onTabChange: (tab: PoQueueTab) => void;
  counts: PoQueueCounts;
  value: PurchaseOrdersFiltersValue;
  onChange: (next: PurchaseOrdersFiltersValue) => void;
  onReset: () => void;
}

const BILLING_SEGMENTS: ReadonlyArray<{ value: PoBillingFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'unbilled', label: 'Unbilled' },
  { value: 'partial', label: 'Partial' },
  { value: 'settled', label: 'Settled' },
];

/**
 * Work-queue tabs paired with a secondary billing, search, and validity date filter toolbar.
 */
export function PurchaseOrdersFilterBar({
  activeTab,
  onTabChange,
  counts,
  value,
  onChange,
  onReset,
}: PurchaseOrdersFilterBarProps) {
  const hasSecondaryFilters = value.validFrom !== '' || value.validUntil !== '';
  const [expandedOverride, setExpandedOverride] = useState<{
    baseHasSecondary: boolean;
    open: boolean;
  } | null>(null);

  const showMore =
    expandedOverride && expandedOverride.baseHasSecondary === hasSecondaryFilters
      ? expandedOverride.open
      : hasSecondaryFilters;

  const hasActiveFilters =
    activeTab !== 'all' ||
    value.search !== '' ||
    value.billing !== 'all' ||
    value.validFrom !== '' ||
    value.validUntil !== '';

  const secondaryCount =
    (value.validFrom !== '' ? 1 : 0) + (value.validUntil !== '' ? 1 : 0);

  const queueTabs: ReadonlyArray<{
    id: PoQueueTab;
    label: string;
    count: number;
    urgentTone?: 'rose' | 'amber';
  }> = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'open', label: 'Open', count: counts.open },
    {
      id: 'needs_action',
      label: 'Needs action',
      count: counts.needsAction,
      urgentTone:
        counts.needsAction > 0 ? (counts.hasOverbilled ? 'rose' : 'amber') : undefined,
    },
    { id: 'closed', label: 'Closed', count: counts.closed },
  ];

  return (
    <div className="space-y-3 overflow-visible">
      {/* Work-queue navigation tabs */}
      <div
        role="tablist"
        aria-label="Purchase order queues"
        className="flex items-center gap-1 overflow-x-auto border-b border-slate-200"
      >
        {queueTabs.map((tab) => {
          const isActive = activeTab === tab.id;
          const badgeClass =
            tab.urgentTone === 'rose'
              ? 'bg-rose-100 text-rose-700'
              : tab.urgentTone === 'amber'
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
              onClick={() => onTabChange(tab.id)}
              className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                isActive
                  ? 'border-blue-600 font-semibold text-blue-700'
                  : 'border-transparent font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${badgeClass}`}
              >
                {String(tab.count)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Compact secondary filter toolbar */}
      <section
        aria-label="Filter purchase orders"
        className="overflow-visible rounded-xl border border-slate-200 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[200px] flex-1">
            <label htmlFor="po-filter-search" className="sr-only">
              Search purchase orders
            </label>
            <input
              id="po-filter-search"
              type="search"
              value={value.search}
              onChange={(e) => onChange({ ...value, search: e.target.value })}
              placeholder="Search PO #, vendor, or line item…"
              className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-3 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 [&::-webkit-search-cancel-button]:appearance-none"
            />
            {value.search ? (
              <button
                type="button"
                aria-label="Clear purchase order search"
                onClick={() => onChange({ ...value, search: '' })}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded px-1 text-sm font-medium text-slate-400 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                ×
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden text-xs font-medium text-slate-500 sm:inline">Billing</span>
            <div
              role="group"
              aria-label="Filter purchase orders by billing status"
              className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
            >
              {BILLING_SEGMENTS.map((segment) => {
                const isSelected = value.billing === segment.value;
                return (
                  <button
                    key={segment.value}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onChange({ ...value, billing: segment.value })}
                    className={`rounded-md px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                      isSelected
                        ? 'bg-white font-medium text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {segment.label}
                  </button>
                );
              })}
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
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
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
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Reset
              </button>
            ) : null}
          </div>
        </div>

        {showMore ? (
          <div className="mt-3 grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2 lg:max-w-xl">
            <div>
              <label
                htmlFor="po-filter-valid-from"
                className="block text-[13px] font-medium text-slate-700"
              >
                Valid from
              </label>
              <div className="mt-1.5">
                <DatePickerInput
                  id="po-filter-valid-from"
                  value={value.validFrom}
                  onChange={(validFrom) => onChange({ ...value, validFrom })}
                  placeholder="Start date"
                  ariaLabel="Valid from"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="po-filter-valid-until"
                className="block text-[13px] font-medium text-slate-700"
              >
                Valid until
              </label>
              <div className="mt-1.5">
                <DatePickerInput
                  id="po-filter-valid-until"
                  value={value.validUntil}
                  onChange={(validUntil) => onChange({ ...value, validUntil })}
                  placeholder="End date"
                  ariaLabel="Valid until"
                />
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
