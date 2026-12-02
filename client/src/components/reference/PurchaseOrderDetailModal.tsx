import { useState } from 'react';
import type { PurchaseOrderWithBalance } from '@volt/shared';
import { ApiClientError, updatePurchaseOrder } from '../../lib/api';
import {
  formatCents,
  formatDateShort,
  formatQuantity,
  formatUnitPriceE4,
  getPoOperationalStatus,
} from '../../lib/format';
import { PoStatusBadges } from '../common/DecisionBadge';
import { ModalDialog } from '../common/ModalDialog';
import { MoneyText } from '../common/MoneyText';

interface PurchaseOrderDetailModalProps {
  po: PurchaseOrderWithBalance | null;
  onClose: () => void;
  onUpdated?: (po: PurchaseOrderWithBalance) => void;
}

/**
 * Document-style modal showing PO balance breakdown, utilization progress, line items, and close/reopen control.
 */
export function PurchaseOrderDetailModal({
  po,
  onClose,
  onUpdated,
}: PurchaseOrderDetailModalProps) {
  const [updating, setUpdating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!po) {
    return null;
  }

  const op = getPoOperationalStatus(po);
  const needsClosureHighlight = (op.isSettledOpen || op.isExpired) && !op.isOverbilled;
  const clampedUtilizationPct = Math.min(100, Math.max(0, op.percentBilled));

  const handleToggleStatus = async () => {
    if (updating) return;
    setErrorMsg(null);
    setUpdating(true);
    try {
      const nextStatus = po.status === 'open' ? 'closed' : 'open';
      const result = await updatePurchaseOrder(po.id, { status: nextStatus });
      onUpdated?.(result.purchase_order);
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : `Could not update purchase order ${po.id}.`,
        );
      }
    } finally {
      setUpdating(false);
    }
  };

  return (
    <ModalDialog
      open
      size="xl"
      title={`Purchase order ${po.id}`}
      onClose={onClose}
      preventClose={updating}
    >
      <div className="space-y-5">
        {/* Header Summary */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <p className="font-mono text-base font-semibold tracking-tight text-slate-900">
              {po.id}
            </p>
            <p className="mt-0.5 text-[13px] text-slate-600">
              {po.vendor_name}{' '}
              <span className="font-mono text-xs text-slate-400">· {po.vendor_id}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PoStatusBadges status={op} />
            {op.isClosed ? (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                {po.remaining_balance_cents <= 0 ? 'Fully settled' : 'Closed with remaining balance'}
              </span>
            ) : null}
          </div>
        </div>

        {/* 4-Tile Financial Summary Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
            <p className="text-xs font-medium text-slate-500">PO Total</p>
            <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900">
              <MoneyText cents={po.total_cents} currency={po.currency} />
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
            <p className="text-xs font-medium text-slate-500">Billed to Date</p>
            <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-800">
              <MoneyText cents={po.billed_cents} currency={po.currency} />
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
            <p className="text-xs font-medium text-slate-500">Remaining Balance</p>
            <p className="mt-1 font-mono text-sm font-semibold tabular-nums">
              <MoneyText
                cents={po.remaining_balance_cents}
                currency={po.currency}
                signedEmphasis
              />
            </p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
            <p className="text-xs font-medium text-slate-500">Valid Window</p>
            <p className="mt-1 font-mono text-xs font-medium tabular-nums text-slate-800">
              {formatDateShort(po.valid_from)} → {formatDateShort(po.valid_until)}
            </p>
          </div>
        </div>

        {/* Budget Utilization Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-600">Budget utilization</span>
            <span className="font-mono font-semibold tabular-nums text-slate-800">
              {String(op.percentBilled)}% billed
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={clampedUtilizationPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Budget utilization: ${String(op.percentBilled)}% billed`}
            className="h-2 w-full overflow-hidden rounded-full bg-slate-200"
          >
            <div
              className={`h-full rounded-full transition-all duration-300 ease-out ${
                op.isClosed ? 'bg-slate-400' : op.barClassName
              }`}
              style={{ width: `${String(clampedUtilizationPct)}%` }}
            />
          </div>
        </div>

        {op.needsAction ? (
          <div className="space-y-2">
            {op.isOverbilled ? (
              <div
                role="status"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-900"
              >
                Billed invoices exceed this PO total by{' '}
                <strong className="font-mono font-semibold tabular-nums">
                  {formatCents(Math.abs(po.remaining_balance_cents), po.currency)}
                </strong>
                . Review linked invoices before closing.
              </div>
            ) : null}
            {op.isSettledOpen ? (
              <div
                role="status"
                className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-900"
              >
                This PO is 100% billed with {formatCents(0, po.currency)} remaining and ready to close.
              </div>
            ) : null}
            {op.isExpired ? (
              <div
                role="status"
                className="rounded-lg border border-orange-200 bg-orange-50 px-3.5 py-2.5 text-[13px] text-orange-900"
              >
                This PO&apos;s validity window ended on{' '}
                <span className="font-mono font-medium">{po.valid_until}</span>. Close it to stop
                future invoices from matching.
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Itemized Line Items Table */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Itemized line items
            </h3>
            <span className="font-mono text-xs tabular-nums text-slate-500">
              {String(po.line_balances.length)}{' '}
              {po.line_balances.length === 1 ? 'line' : 'lines'}
            </span>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <th scope="col" className="px-3.5 py-2.5">
                    #
                  </th>
                  <th scope="col" className="px-3.5 py-2.5">
                    Description
                  </th>
                  <th scope="col" className="px-3.5 py-2.5 text-right">
                    Unit price
                  </th>
                  <th scope="col" className="px-3.5 py-2.5 text-right">
                    Ordered qty
                  </th>
                  <th scope="col" className="px-3.5 py-2.5 text-right">
                    Billed qty
                  </th>
                  <th scope="col" className="px-3.5 py-2.5 text-right">
                    Remaining qty
                  </th>
                  <th scope="col" className="px-3.5 py-2.5 text-right">
                    Line amount
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {po.line_balances.map((line) => (
                  <tr key={line.line_number}>
                    <td className="px-3.5 py-2.5 font-mono tabular-nums text-slate-500">
                      {String(line.line_number)}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-800">{line.description}</td>
                    <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {formatUnitPriceE4(line.unit_price_e4)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {formatQuantity(line.quantity)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {formatQuantity(line.billed_quantity)}
                    </td>
                    <td
                      className={`px-3.5 py-2.5 text-right font-mono tabular-nums font-medium ${
                        line.remaining_quantity < 0 ? 'text-rose-700' : 'text-slate-900'
                      }`}
                    >
                      {formatQuantity(line.remaining_quantity)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-mono font-medium tabular-nums text-slate-900">
                      <MoneyText cents={line.amount_cents} currency={po.currency} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {errorMsg ? (
          <div
            role="alert"
            className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-800"
          >
            {errorMsg}
          </div>
        ) : null}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3">
          <button
            type="button"
            disabled={updating}
            onClick={onClose}
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
          >
            Close
          </button>
          <button
            type="button"
            disabled={updating}
            onClick={() => {
              void handleToggleStatus();
            }}
            className={
              needsClosureHighlight
                ? 'rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50'
                : 'rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-800 shadow-xs hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50'
            }
          >
            {updating ? 'Updating…' : po.status === 'open' ? 'Close PO' : 'Reopen PO'}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
