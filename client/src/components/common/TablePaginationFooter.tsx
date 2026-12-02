import { useId } from 'react';

interface TablePaginationFooterProps {
  page: number;
  pageSize: number;
  totalItems: number;
  itemLabel: string;
  pageSizeOptions?: readonly number[];
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextPageSize: number) => void;
  disabled?: boolean;
}

const DEFAULT_PAGE_SIZE_OPTIONS = [10, 25, 50] as const;

/**
 * Shared anchored pagination footer with item range readout, page-size selector, and Previous/Next controls.
 */
export function TablePaginationFooter({
  page,
  pageSize,
  totalItems,
  itemLabel,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  onPageChange,
  onPageSizeChange,
  disabled = false,
}: TablePaginationFooterProps) {
  const selectId = useId();
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const startIdx = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(totalItems, safePage * pageSize);

  return (
    <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white px-5 py-3 text-xs text-slate-600">
      <span>
        {totalItems === 0 ? (
          <>
            Showing{' '}
            <strong className="font-mono font-semibold tabular-nums text-slate-900">0</strong> of{' '}
            <strong className="font-mono font-semibold tabular-nums text-slate-900">0</strong>{' '}
            {itemLabel}
          </>
        ) : (
          <>
            Showing{' '}
            <strong className="font-mono font-semibold tabular-nums text-slate-900">
              {String(startIdx)}–{String(endIdx)}
            </strong>{' '}
            of{' '}
            <strong className="font-mono font-semibold tabular-nums text-slate-900">
              {String(totalItems)}
            </strong>{' '}
            {itemLabel}
          </>
        )}
      </span>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5">
          <label htmlFor={selectId} className="text-slate-600">
            Rows
          </label>
          <select
            id={selectId}
            value={String(pageSize)}
            disabled={disabled}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              onPageSizeChange(
                Number.isFinite(parsed) && parsed > 0
                  ? parsed
                  : (pageSizeOptions[0] ?? 10),
              );
            }}
            className="h-8 rounded-lg border border-slate-300 bg-white px-2 font-mono text-xs tabular-nums text-slate-800 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {pageSizeOptions.map((option) => (
              <option key={option} value={String(option)}>
                {String(option)}
              </option>
            ))}
          </select>
        </div>

        <span className="font-mono tabular-nums text-slate-700">
          Page <strong className="font-semibold text-slate-900">{String(safePage)}</strong> of{' '}
          <strong className="font-semibold text-slate-900">{String(totalPages)}</strong>
        </span>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled || safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
            className="h-8 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-45"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={disabled || safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
            className="h-8 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-45"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
