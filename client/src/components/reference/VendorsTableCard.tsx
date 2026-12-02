import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Vendor, VendorStatus } from '@volt/shared';
import { ApiClientError, deleteVendor, updateVendor } from '../../lib/api';
import { ReferenceStatusBadge } from '../common/DecisionBadge';
import { ModalDialog } from '../common/ModalDialog';
import { EmptyState } from '../common/StatusState';
import { TablePaginationFooter } from '../common/TablePaginationFooter';
import { EditVendorModal } from './EditVendorModal';

interface VendorsTableCardProps {
  vendors: ReadonlyArray<Vendor>;
  headerAction?: ReactNode;
  fillHeight?: boolean;
  onUpdated?: (vendor: Vendor) => void;
  onDeleted?: (vendor: Vendor) => void;
  onBatchAction?: (message: string) => void;
}

/**
 * Displays the searchable vendor directory with checkbox selection and contextual top action bar.
 */
export function VendorsTableCard({
  vendors,
  headerAction,
  fillHeight = false,
  onUpdated,
  onDeleted,
  onBatchAction,
}: VendorsTableCardProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | VendorStatus>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [rawSelectedIds, setRawSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editingTarget, setEditingTarget] = useState<{
    vendor: Vendor;
    initialStatus?: VendorStatus;
  } | null>(null);
  const [removeTargets, setRemoveTargets] = useState<Vendor[] | null>(null);
  const [deleteError, setDeleteError] = useState<{
    code?: string;
    message: string;
  } | null>(null);

  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const vendorById = useMemo(
    () => new Map(vendors.map((vendor) => [vendor.id, vendor])),
    [vendors],
  );

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const filteredVendors = useMemo(() => {
    return vendors.filter((vendor) => {
      if (statusFilter !== 'all' && vendor.status !== statusFilter) return false;
      if (!trimmedQuery) return true;
      if (vendor.id.toLowerCase().includes(trimmedQuery)) return true;
      if (vendor.name.toLowerCase().includes(trimmedQuery)) return true;
      if (vendor.status.toLowerCase().includes(trimmedQuery)) return true;
      if (vendor.tax_id && vendor.tax_id.toLowerCase().includes(trimmedQuery)) return true;
      return vendor.aliases.some((alias) => alias.toLowerCase().includes(trimmedQuery));
    });
  }, [vendors, statusFilter, trimmedQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredVendors.length / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const paginatedVendors = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredVendors.slice(start, start + pageSize);
  }, [filteredVendors, safePage, pageSize]);

  // Scope derived selection strictly to rows currently rendered on the active page.
  const selectedIds = useMemo(() => {
    const pageIdSet = new Set(paginatedVendors.map((v) => v.id));
    const next = new Set<string>();
    for (const id of rawSelectedIds) {
      if (pageIdSet.has(id) && vendorById.has(id)) {
        next.add(id);
      }
    }
    return next;
  }, [rawSelectedIds, paginatedVendors, vendorById]);

  const selectedVendors = useMemo(() => {
    const list: Vendor[] = [];
    for (const vendor of paginatedVendors) {
      if (selectedIds.has(vendor.id)) {
        list.push(vendor);
      }
    }
    return list;
  }, [paginatedVendors, selectedIds]);

  const visibleSelectedCount = paginatedVendors.reduce(
    (count, vendor) => (selectedIds.has(vendor.id) ? count + 1 : count),
    0,
  );
  const allVisibleSelected =
    paginatedVendors.length > 0 && visibleSelectedCount === paginatedVendors.length;
  const partiallyVisibleSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < paginatedVendors.length;

  const hasModalOpen =
    editingTarget !== null || (removeTargets !== null && removeTargets.length > 0);

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = partiallyVisibleSelected;
    }
  }, [partiallyVisibleSelected]);

  // Clear selection when clicking blank page/card whitespace or pressing Escape (when no modal is open).
  useEffect(() => {
    if (selectedIds.size === 0 || hasModalOpen) return;

    const handleMouseDown = (event: MouseEvent): void => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          '[data-vendor-selection-keep="true"], a, button, input, select, textarea, label, [role="dialog"]',
        )
      ) {
        return;
      }
      setRawSelectedIds(new Set());
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setRawSelectedIds(new Set());
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectedIds.size, hasModalOpen]);

  if (vendors.length === 0) {
    return (
      <EmptyState
        title="No vendors registered"
        description="Registered vendors appear here once added or seeded."
        action={headerAction}
      />
    );
  }

  const toggleOne = (vendorId: string) => {
    setRawSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(vendorId)) {
        next.delete(vendorId);
      } else {
        next.add(vendorId);
      }
      return next;
    });
  };

  const toggleAllVisible = () => {
    setRawSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const vendor of paginatedVendors) {
          next.delete(vendor.id);
        }
      } else {
        for (const vendor of paginatedVendors) {
          next.add(vendor.id);
        }
      }
      return next;
    });
  };

  const handleSearchChange = (nextQuery: string) => {
    setSearchQuery(nextQuery);
    setPage(1);
    setRawSelectedIds(new Set());
  };

  const handleStatusFilterChange = (nextFilter: 'all' | VendorStatus) => {
    setStatusFilter(nextFilter);
    setPage(1);
    setRawSelectedIds(new Set());
  };

  const handleResetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setPage(1);
    setRawSelectedIds(new Set());
  };

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage);
    setRawSelectedIds(new Set());
  };

  const handlePageSizeChange = (nextSize: number) => {
    setPageSize(nextSize);
    setPage(1);
    setRawSelectedIds(new Set());
  };

  const removeFromSelection = (ids: ReadonlyArray<string>) => {
    setRawSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        next.delete(id);
      }
      return next;
    });
  };

  const singleSelected = selectedVendors.length === 1 ? selectedVendors[0] : null;
  const blockedSelected = selectedVendors.filter((v) => v.status === 'blocked');
  const hasBlockedSelected = blockedSelected.length > 0;

  const runBulkStatusUpdate = async (
    targets: ReadonlyArray<Vendor>,
    nextStatus: VendorStatus,
    clearAllIfEmptyErrors: boolean,
  ): Promise<string[]> => {
    const succeededIds: string[] = [];
    const errors: string[] = [];
    let lastUpdated: Vendor | null = null;

    for (const vendor of targets) {
      try {
        const result = await updateVendor(vendor.id, { status: nextStatus });
        succeededIds.push(vendor.id);
        lastUpdated = result.vendor;
      } catch (err: unknown) {
        const reason =
          err instanceof ApiClientError || err instanceof Error ? err.message : 'Update failed';
        errors.push(`${vendor.id}: ${reason}`);
      }
    }

    if (clearAllIfEmptyErrors && errors.length === 0 && succeededIds.length > 0) {
      setRawSelectedIds(new Set());
    } else if (succeededIds.length > 0) {
      removeFromSelection(succeededIds);
    }

    if (succeededIds.length > 0) {
      const verb = nextStatus === 'blocked' ? 'Blocked' : 'Approved';
      if (onBatchAction) {
        onBatchAction(
          `${verb} ${String(succeededIds.length)} ${succeededIds.length === 1 ? 'vendor' : 'vendors'}.`,
        );
      } else if (lastUpdated) {
        onUpdated?.(lastUpdated);
      }
    }

    return errors;
  };

  const handleStatusAction = async () => {
    if (actionBusy || selectedVendors.length === 0) return;
    setActionError(null);

    if (singleSelected) {
      if (
        singleSelected.status === 'blocked' &&
        (!singleSelected.tax_id || singleSelected.tax_id.trim().length === 0)
      ) {
        setEditingTarget({ vendor: singleSelected, initialStatus: 'approved' });
        return;
      }

      const nextStatus: VendorStatus =
        singleSelected.status === 'approved' ? 'blocked' : 'approved';
      setActionBusy(true);
      try {
        const result = await updateVendor(singleSelected.id, { status: nextStatus });
        setRawSelectedIds(new Set());
        onUpdated?.(result.vendor);
      } catch (err: unknown) {
        setActionError(
          err instanceof ApiClientError || err instanceof Error
            ? err.message
            : `Could not update vendor ${singleSelected.name}.`,
        );
      } finally {
        setActionBusy(false);
      }
      return;
    }

    // Multi-selection: Approve all when any selected vendor is blocked; otherwise Block all approved vendors.
    setActionBusy(true);
    try {
      if (!hasBlockedSelected) {
        const errors = await runBulkStatusUpdate(selectedVendors, 'blocked', true);
        if (errors.length > 0) {
          setActionError(errors.join(' · '));
        }
        return;
      }

      const approvableBlocked = blockedSelected.filter(
        (v) => v.tax_id !== null && v.tax_id.trim().length > 0,
      );
      const missingTaxIdBlocked = blockedSelected.filter(
        (v) => !v.tax_id || v.tax_id.trim().length === 0,
      );

      const errors =
        approvableBlocked.length > 0
          ? await runBulkStatusUpdate(
              approvableBlocked,
              'approved',
              missingTaxIdBlocked.length === 0,
            )
          : [];

      const messages: string[] = [...errors];
      if (missingTaxIdBlocked.length > 0 && missingTaxIdBlocked[0]) {
        if (missingTaxIdBlocked.length > 1) {
          const names = missingTaxIdBlocked.map((v) => `${v.name} (${v.id})`).join(', ');
          messages.push(
            `A Tax ID must be added before approving ${names}. Add a Tax ID for ${missingTaxIdBlocked[0].name} in the edit dialog first.`,
          );
        }
        setEditingTarget({ vendor: missingTaxIdBlocked[0], initialStatus: 'approved' });
      }

      if (messages.length > 0) {
        setActionError(messages.join(' · '));
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleOpenRemoveDialog = () => {
    if (selectedVendors.length === 0) return;
    setActionError(null);
    setDeleteError(null);
    setRemoveTargets(selectedVendors);
  };

  const handleCloseRemoveDialog = () => {
    if (actionBusy) return;
    setRemoveTargets(null);
    setDeleteError(null);
  };

  const handleConfirmRemove = async () => {
    if (!removeTargets || removeTargets.length === 0 || actionBusy) return;
    setDeleteError(null);
    setActionBusy(true);

    try {
      const deleted: Vendor[] = [];
      const inUseNames: string[] = [];
      const otherErrors: string[] = [];

      for (const vendor of removeTargets) {
        try {
          await deleteVendor(vendor.id);
          deleted.push(vendor);
        } catch (err: unknown) {
          if (err instanceof ApiClientError && err.code === 'VENDOR_IN_USE') {
            inUseNames.push(`${vendor.name} (${vendor.id})`);
          } else {
            const msg =
              err instanceof ApiClientError || err instanceof Error
                ? err.message
                : 'Deletion failed';
            otherErrors.push(`${vendor.name}: ${msg}`);
          }
        }
      }

      const hasErrors = inUseNames.length > 0 || otherErrors.length > 0;
      if (!hasErrors && deleted.length > 0) {
        setRawSelectedIds(new Set());
      } else if (deleted.length > 0) {
        removeFromSelection(deleted.map((v) => v.id));
      }

      if (deleted.length > 0) {
        if (deleted.length === 1 && deleted[0] && onDeleted) {
          onDeleted(deleted[0]);
        } else if (onBatchAction) {
          onBatchAction(
            `Removed ${String(deleted.length)} ${deleted.length === 1 ? 'vendor' : 'vendors'} from directory.`,
          );
        } else if (deleted[0] && onDeleted) {
          onDeleted(deleted[0]);
        }
      }

      if (hasErrors) {
        const parts: string[] = [];
        if (inUseNames.length > 0) {
          parts.push(
            removeTargets.length === 1
              ? 'Cannot remove vendor because it is linked to existing purchase orders or invoice runs; block the vendor instead.'
              : `Could not remove ${inUseNames.join(', ')} because they are linked to existing purchase orders or invoice runs; block them instead.`,
          );
        }
        if (otherErrors.length > 0) {
          parts.push(...otherErrors);
        }
        const combinedMsg = parts.join(' ');
        if (deleted.length > 0) {
          // Some succeeded and dialog closes while partial failure appears clearly in banner
          setRemoveTargets(null);
          setActionError(combinedMsg);
        } else {
          setDeleteError({
            code: inUseNames.length > 0 && otherErrors.length === 0 ? 'VENDOR_IN_USE' : 'DELETE_FAILED',
            message: combinedMsg,
          });
        }
        return;
      }

      setRemoveTargets(null);
    } finally {
      setActionBusy(false);
    }
  };

  const handleBlockFromRemoveDialog = async () => {
    if (!removeTargets || removeTargets.length !== 1 || !removeTargets[0] || actionBusy) return;
    const target = removeTargets[0];
    setDeleteError(null);
    setActionBusy(true);
    try {
      const result = await updateVendor(target.id, { status: 'blocked' });
      setRawSelectedIds(new Set());
      setRemoveTargets(null);
      onUpdated?.(result.vendor);
    } catch (err: unknown) {
      setDeleteError({
        code: err instanceof ApiClientError ? err.code : undefined,
        message:
          err instanceof ApiClientError || err instanceof Error
            ? err.message
            : `Could not block vendor ${target.name}.`,
      });
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <>
      <section
        className={`overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)] ${
          fillHeight ? 'flex min-h-0 flex-1 flex-col' : ''
        }`}
      >
        <div className="shrink-0 flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold text-slate-900">Registered vendors</h2>
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2.5">
            <div
              role="group"
              aria-label="Filter vendors by status"
              className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
            >
              {(
                [
                  { value: 'all', label: 'All' },
                  { value: 'approved', label: 'Approved' },
                  { value: 'blocked', label: 'Blocked' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  aria-pressed={statusFilter === tab.value}
                  onClick={() => handleStatusFilterChange(tab.value)}
                  className={`rounded-md px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    statusFilter === tab.value
                      ? 'bg-white font-medium text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:max-w-xs">
              <input
                type="search"
                aria-label="Search vendors"
                value={searchQuery}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="Search by ID, name, alias, tax ID, or status…"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-3 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 [&::-webkit-search-cancel-button]:appearance-none"
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label="Clear vendor search"
                  onClick={() => handleSearchChange('')}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded px-1 text-sm font-medium text-slate-400 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  ×
                </button>
              ) : null}
            </div>
            {headerAction ? <div className="shrink-0">{headerAction}</div> : null}
          </div>
        </div>

        {selectedVendors.length > 0 ? (
          <div
            role="region"
            aria-label="Selected vendor actions"
            data-vendor-selection-keep="true"
            className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-blue-200 bg-blue-50/80 px-5 py-2.5 text-[13px] text-slate-900"
          >
            <div className="flex items-center gap-3">
              <span className="font-mono font-semibold tabular-nums text-blue-900">
                {String(selectedVendors.length)}{' '}
                {selectedVendors.length === 1 ? 'vendor selected' : 'vendors selected'}
              </span>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setRawSelectedIds(new Set())}
                className="text-xs font-medium text-blue-700 underline hover:text-blue-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
              >
                Clear
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {singleSelected ? (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    setActionError(null);
                    setEditingTarget({ vendor: singleSelected });
                  }}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 shadow-xs hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                >
                  Edit
                </button>
              ) : null}

              {singleSelected ? (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    void handleStatusAction();
                  }}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 shadow-xs hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                >
                  {actionBusy
                    ? 'Updating…'
                    : singleSelected.status === 'approved'
                      ? 'Block'
                      : 'Approve'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    void handleStatusAction();
                  }}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 shadow-xs hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                >
                  {actionBusy ? 'Updating…' : hasBlockedSelected ? 'Approve all' : 'Block all'}
                </button>
              )}

              <button
                type="button"
                disabled={actionBusy}
                onClick={handleOpenRemoveDialog}
                className="rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 shadow-xs hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-600 disabled:opacity-50"
              >
                Remove
              </button>
            </div>
          </div>
        ) : null}

        {actionError ? (
          <div
            role="alert"
            className="shrink-0 flex items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-5 py-2.5 text-xs text-rose-900"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="font-medium text-rose-800 underline hover:text-rose-950"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {filteredVendors.length === 0 ? (
          <div className={fillHeight ? 'flex-1 px-5 py-10 text-center' : 'px-5 py-10 text-center'}>
            <p className="text-sm font-medium text-slate-800">No matching vendors</p>
            <p className="mt-1 text-xs text-slate-500">
              {trimmedQuery
                ? `No ${statusFilter === 'all' ? '' : `${statusFilter} `}vendors matched “${searchQuery.trim()}”.`
                : `No ${statusFilter} vendors registered.`}
            </p>
            <button
              type="button"
              onClick={handleResetFilters}
              className="mt-3 rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Reset filters
            </button>
          </div>
        ) : (
          <div
            className={
              fillHeight ? 'volt-scroll min-h-0 flex-1 overflow-auto' : 'overflow-x-auto'
            }
          >
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="sticky top-0 z-10 bg-slate-100 shadow-[inset_0_-1px_0_0_#e2e8f0]">
                <tr className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <th scope="col" className="w-10 px-4 py-3">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      aria-label="Select all visible vendors on this page"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      className="h-4 w-4 rounded border-slate-300 accent-blue-600 text-blue-600 focus:ring-blue-600"
                    />
                  </th>
                  <th scope="col" className="px-4 py-3">Vendor ID</th>
                  <th scope="col" className="px-4 py-3">Legal name</th>
                  <th scope="col" className="px-4 py-3">Aliases</th>
                  <th scope="col" className="px-4 py-3">Tax ID</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {paginatedVendors.map((vendor) => {
                  const isSelected = selectedIds.has(vendor.id);
                  const rowTextClass =
                    vendor.status === 'blocked' ? 'text-slate-400' : 'text-slate-900';
                  return (
                    <tr
                      key={vendor.id}
                      data-vendor-selection-keep="true"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('input,button,a')) return;
                        if (window.getSelection()?.toString()) return;
                        toggleOne(vendor.id);
                      }}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-blue-50/75 hover:bg-blue-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="w-10 px-4 py-3.5">
                        <input
                          type="checkbox"
                          aria-label={`Select ${vendor.name}`}
                          checked={isSelected}
                          onChange={() => toggleOne(vendor.id)}
                          className="h-4 w-4 rounded border-slate-300 accent-blue-600 text-blue-600 focus:ring-blue-600"
                        />
                      </td>
                      <td className={`px-4 py-3.5 font-mono font-semibold tabular-nums ${rowTextClass}`}>
                        {vendor.id}
                      </td>
                      <td className={`px-4 py-3.5 font-medium ${rowTextClass}`}>{vendor.name}</td>
                      <td className={`px-4 py-3.5 ${rowTextClass}`}>
                        {vendor.aliases.length > 0 ? vendor.aliases.join(', ') : '—'}
                      </td>
                      <td className={`px-4 py-3.5 font-mono tabular-nums ${rowTextClass}`}>
                        {vendor.tax_id ?? <span className="italic">None</span>}
                      </td>
                      <td className="px-4 py-3.5">
                        <ReferenceStatusBadge status={vendor.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <TablePaginationFooter
          page={safePage}
          pageSize={pageSize}
          totalItems={filteredVendors.length}
          itemLabel="vendors"
          onPageChange={handlePageChange}
          onPageSizeChange={handlePageSizeChange}
          disabled={actionBusy}
        />
      </section>

      <EditVendorModal
        vendor={editingTarget?.vendor ?? null}
        initialStatus={editingTarget?.initialStatus}
        onClose={() => setEditingTarget(null)}
        onUpdated={(updated) => {
          setRawSelectedIds(new Set());
          onUpdated?.(updated);
        }}
      />

      <ModalDialog
        open={removeTargets !== null && removeTargets.length > 0}
        title={
          removeTargets && removeTargets.length > 1
            ? `Remove ${String(removeTargets.length)} vendors?`
            : 'Remove vendor?'
        }
        onClose={handleCloseRemoveDialog}
        preventClose={actionBusy}
      >
        {removeTargets && removeTargets.length > 0 ? (
          <div className="space-y-4">
            {removeTargets.length === 1 && removeTargets[0] ? (
              <p className="text-[13px] leading-relaxed text-slate-700">
                Remove <strong className="text-slate-900">{removeTargets[0].name}</strong> (
                <span className="font-mono text-xs">{removeTargets[0].id}</span>) from the
                registered vendor directory?
              </p>
            ) : (
              <div className="space-y-2">
                <p className="text-[13px] leading-relaxed text-slate-700">
                  Remove the following{' '}
                  <strong className="text-slate-900">{String(removeTargets.length)}</strong>{' '}
                  selected vendors from the directory?
                </p>
                <ul className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  {removeTargets.map((v) => (
                    <li key={v.id} className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-slate-900">{v.name}</span>
                      <span className="font-mono text-slate-500">{v.id}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-xs leading-relaxed text-slate-500">
              Only unreferenced vendors with no linked purchase orders or invoice runs can be
              removed. Referenced vendors must be blocked instead.
            </p>

            {deleteError ? (
              <div
                role="alert"
                className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2.5 text-[13px] text-rose-800"
              >
                {deleteError.message}
              </div>
            ) : null}

            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleCloseRemoveDialog}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
              >
                Cancel
              </button>

              {deleteError?.code === 'VENDOR_IN_USE' &&
              removeTargets.length === 1 &&
              removeTargets[0]?.status === 'approved' ? (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    void handleBlockFromRemoveDialog();
                  }}
                  className="rounded-md bg-blue-600 px-3.5 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                >
                  {actionBusy ? 'Updating…' : 'Block vendor instead'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    void handleConfirmRemove();
                  }}
                  className="rounded-md bg-rose-600 px-3.5 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-600 disabled:opacity-50"
                >
                  {actionBusy
                    ? 'Removing…'
                    : removeTargets.length === 1
                      ? 'Remove vendor'
                      : `Remove ${String(removeTargets.length)} vendors`}
                </button>
              )}
            </div>
          </div>
        ) : null}
      </ModalDialog>
    </>
  );
}
