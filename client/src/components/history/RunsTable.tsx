import { Link, useNavigate } from 'react-router-dom';
import type {
  RunRecord,
  RunSortField,
  SortDirection,
  Vendor,
} from '@volt/shared';
import {
  formatDateShort,
  resolveRunVendorDisplay,
} from '../../lib/format';
import { DecisionBadge } from '../common/DecisionBadge';
import { MoneyText } from '../common/MoneyText';
import { TablePaginationFooter } from '../common/TablePaginationFooter';

interface RunsTableProps {
  items: ReadonlyArray<RunRecord>;
  total: number;
  page: number;
  pageSize: number;
  vendorsById: ReadonlyMap<string, Vendor>;
  sortField: RunSortField;
  sortDirection: SortDirection;
  onSortChange: (field: RunSortField) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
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
  onPageSizeChange,
}: RunsTableProps) {
  const navigate = useNavigate();

  const getAriaSort = (field: RunSortField): 'ascending' | 'descending' | 'none' => {
    if (sortField !== field) return 'none';
    return sortDirection === 'asc' ? 'ascending' : 'descending';
  };

  const renderSortButton = (field: RunSortField, label: string, alignRight = false) => {
    const active = sortField === field;
    const indicator = active ? (sortDirection === 'asc' ? ' ↑' : ' ↓') : '';
    return (
      <button
        type="button"
        onClick={() => onSortChange(field)}
        className={`inline-flex items-center gap-0.5 rounded text-xs font-semibold uppercase tracking-wider hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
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
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
      <div className="volt-scroll min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-[13px]">
          <thead className="sticky top-0 z-10 bg-slate-100 shadow-[inset_0_-1px_0_0_#e2e8f0]">
            <tr className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              <th scope="col" aria-sort={getAriaSort('invoice_number')} className="px-4 py-3">
                {renderSortButton('invoice_number', 'Invoice')}
              </th>
              <th scope="col" aria-sort={getAriaSort('vendor')} className="px-4 py-3">
                {renderSortButton('vendor', 'Vendor')}
              </th>
              <th scope="col" className="px-4 py-3">
                PO
              </th>
              <th scope="col" aria-sort={getAriaSort('invoice_date')} className="px-4 py-3">
                {renderSortButton('invoice_date', 'Invoice date')}
              </th>
              <th scope="col" aria-sort={getAriaSort('invoice_total_cents')} className="px-4 py-3 text-right">
                {renderSortButton('invoice_total_cents', 'Amount', true)}
              </th>
              <th scope="col" aria-sort={getAriaSort('risk_score')} className="px-4 py-3 text-right">
                {renderSortButton('risk_score', 'Risk', true)}
              </th>
              <th scope="col" aria-sort={getAriaSort('decision')} className="px-4 py-3">
                {renderSortButton('decision', 'Outcome')}
              </th>
              <th scope="col" aria-sort={getAriaSort('created_at')} className="px-4 py-3 text-right">
                {renderSortButton('created_at', 'Submitted', true)}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {items.map((run) => (
              <tr
                key={run.id}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('a,button')) return;
                  if (window.getSelection()?.toString()) return;
                  void navigate(`/runs/${encodeURIComponent(run.id)}`);
                }}
                className="cursor-pointer transition-colors hover:bg-slate-50"
              >
                <td className="px-4 py-3.5">
                  <Link
                    to={`/runs/${encodeURIComponent(run.id)}`}
                    className="font-semibold text-slate-900 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    {run.invoice_number_norm ?? run.file_name}
                  </Link>
                  {run.invoice_number_norm ? (
                    <div className="mt-0.5 max-w-[200px] truncate text-xs text-slate-400">
                      {run.file_name}
                    </div>
                  ) : null}
                </td>
                <td className="px-4 py-3.5 text-slate-700">
                  {resolveRunVendorDisplay(run, vendorsById)}
                </td>
                <td className="px-4 py-3.5 font-mono tabular-nums text-slate-600">
                  {run.po_id ?? '—'}
                </td>
                <td className="px-4 py-3.5 font-mono tabular-nums text-slate-700">
                  {formatDateShort(run.invoice_date)}
                </td>
                <td className="px-4 py-3.5 text-right font-medium text-slate-900">
                  <MoneyText cents={run.invoice_total_cents} />
                </td>
                <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                  {run.risk_score !== null ? String(run.risk_score) : '—'}
                </td>
                <td className="px-4 py-3.5">
                  <DecisionBadge decision={run.decision} status={run.status} />
                </td>
                <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-500">
                  {formatDateShort(run.created_at)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <TablePaginationFooter
        page={page}
        pageSize={pageSize}
        totalItems={total}
        itemLabel="runs"
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    </section>
  );
}
