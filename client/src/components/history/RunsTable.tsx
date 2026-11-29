import { Link } from 'react-router-dom';
import type { RunRecord, Vendor } from '@paypilot/shared';
import {
  formatDateShort,
  formatTimestamp,
  resolveRunVendorDisplay,
} from '../../lib/format';
import {
  sortRunsOnPage,
  type HistorySortField,
  type SortDirection,
} from '../../lib/history-sort';
import { DecisionBadge, RunStatusBadge } from '../common/DecisionBadge';
import { MoneyText } from '../common/MoneyText';

interface RunsTableProps {
  items: ReadonlyArray<RunRecord>;
  total: number;
  page: number;
  pageSize: number;
  vendorsById: ReadonlyMap<string, Vendor>;
  sortField: HistorySortField;
  sortDirection: SortDirection;
  onSortChange: (field: HistorySortField) => void;
  onPageChange: (page: number) => void;
}

export function RunsTable({
  items,
  total,
  page,
  pageSize,
  vendorsById,
  sortField,
  sortDirection,
  onSortChange,
  onPageChange,
}: RunsTableProps) {
  const sorted = sortRunsOnPage(items, sortField, sortDirection, vendorsById);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const getAriaSort = (field: HistorySortField): 'ascending' | 'descending' | 'none' => {
    if (sortField !== field) return 'none';
    return sortDirection === 'asc' ? 'ascending' : 'descending';
  };

  const renderSortButton = (field: HistorySortField, label: string, alignRight = false) => {
    const active = sortField === field;
    const indicator = active ? (sortDirection === 'asc' ? ' ↑' : ' ↓') : '';
    return (
      <button
        type="button"
        onClick={() => onSortChange(field)}
        className={`inline-flex items-center gap-0.5 font-semibold uppercase tracking-wide hover:text-slate-900 ${
          alignRight ? 'ml-auto' : ''
        } ${active ? 'text-slate-900' : 'text-slate-500'}`}
      >
        <span>
          {label}
          {indicator}
        </span>
      </button>
    );
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-col gap-1 border-b border-slate-200 px-5 py-3 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
        <span>
          Showing <strong className="text-slate-800">{String(items.length)}</strong> of{' '}
          <strong className="text-slate-800">{String(total)}</strong> matching runs
        </span>
        <span className="text-[11px]">
          Column sorting applies within the current page (server returns newest-first)
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px]">
              <th scope="col" aria-sort={getAriaSort('invoice_number')} className="px-4 py-2.5">
                {renderSortButton('invoice_number', 'Invoice / File')}
              </th>
              <th scope="col" aria-sort={getAriaSort('vendor')} className="px-4 py-2.5">
                {renderSortButton('vendor', 'Vendor')}
              </th>
              <th scope="col" className="px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                PO Ref
              </th>
              <th scope="col" aria-sort={getAriaSort('invoice_date')} className="px-4 py-2.5">
                {renderSortButton('invoice_date', 'Invoice Date')}
              </th>
              <th scope="col" aria-sort={getAriaSort('invoice_total_cents')} className="px-4 py-2.5 text-right">
                {renderSortButton('invoice_total_cents', 'Amount', true)}
              </th>
              <th scope="col" aria-sort={getAriaSort('risk_score')} className="px-4 py-2.5 text-right">
                {renderSortButton('risk_score', 'Risk', true)}
              </th>
              <th scope="col" aria-sort={getAriaSort('decision')} className="px-4 py-2.5">
                {renderSortButton('decision', 'Outcome')}
              </th>
              <th scope="col" aria-sort={getAriaSort('created_at')} className="px-4 py-2.5 text-right">
                {renderSortButton('created_at', 'Submitted', true)}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {sorted.map((run) => (
              <tr key={run.id} className="hover:bg-slate-50">
                <td className="px-4 py-3">
                  <Link
                    to={`/runs/${encodeURIComponent(run.id)}`}
                    className="font-semibold text-slate-900 hover:text-indigo-700"
                  >
                    {run.invoice_number_norm ?? run.file_name}
                  </Link>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                    <span className="max-w-[180px] truncate">{run.file_name}</span>
                    <span className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px] text-slate-600">
                      {run.origin}
                    </span>
                  </div>
                </td>
                <td className="px-4 py-3 text-slate-700">
                  {resolveRunVendorDisplay(run, vendorsById)}
                </td>
                <td className="px-4 py-3 font-mono text-slate-600">{run.po_id ?? '—'}</td>
                <td className="px-4 py-3 font-mono text-slate-700">
                  {formatDateShort(run.invoice_date)}
                </td>
                <td className="px-4 py-3 text-right font-medium text-slate-900">
                  <MoneyText cents={run.invoice_total_cents} />
                </td>
                <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                  {run.risk_score !== null ? String(run.risk_score) : '—'}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <DecisionBadge decision={run.decision} status={run.status} />
                    <RunStatusBadge status={run.status} />
                  </div>
                </td>
                <td className="px-4 py-3 text-right text-slate-500">
                  {formatTimestamp(run.created_at)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-xs">
        <span className="text-slate-600">
          Page <strong className="text-slate-900">{String(page)}</strong> of{' '}
          <strong className="text-slate-900">{String(totalPages)}</strong>
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </section>
  );
}
