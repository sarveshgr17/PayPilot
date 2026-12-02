import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  DecisionSchema,
  RunSortFieldSchema,
  RunStatusSchema,
  SortDirectionSchema,
  type ListRunsResponse,
  type RunSortField,
  type RunStats,
  type SortDirection,
  type Vendor,
} from '@volt/shared';
import {
  ApiClientError,
  exportRunsCsv,
  fetchRunsList,
  fetchStats,
  fetchVendors,
} from '../lib/api';
import { buildVendorLookup } from '../lib/format';
import { useResourceInvalidation } from '../lib/useAsyncResource';
import {
  RunsFilterBar,
  type HistoryDecisionFilter,
  type HistoryFiltersValue,
  type HistoryQueueCounts,
} from '../components/history/RunsFilterBar';
import { RunsTable } from '../components/history/RunsTable';
import { PageHeader } from '../components/common/PageHeader';
import {
  EmptyState,
  ErrorBanner,
  LoadingPanel,
} from '../components/common/StatusState';

interface HistoryPageProps {
  resetNonce: number;
}

function readFiltersFromParams(params: URLSearchParams): {
  filters: HistoryFiltersValue;
  page: number;
  pageSize: number;
  sortBy: RunSortField;
  sortDir: SortDirection;
} {
  const rawDecision = params.get('decision') ?? '';
  let decision: HistoryDecisionFilter | '' = '';
  if (rawDecision === 'needs_attention') {
    decision = 'needs_attention';
  } else {
    const parsedDecision = DecisionSchema.safeParse(rawDecision);
    if (parsedDecision.success) {
      decision = parsedDecision.data;
    }
  }
  const rawStatus = params.get('status') ?? '';
  const parsedStatus = RunStatusSchema.safeParse(rawStatus);
  const parsedSortBy = RunSortFieldSchema.safeParse(params.get('sortBy') ?? '');
  const parsedSortDir = SortDirectionSchema.safeParse(params.get('sortDir') ?? '');
  const rawPage = Number.parseInt(params.get('page') ?? '1', 10);
  const rawPageSize = Number.parseInt(params.get('pageSize') ?? '10', 10);

  return {
    filters: {
      search: params.get('search') ?? '',
      decision,
      status: parsedStatus.success ? parsedStatus.data : '',
      vendor: params.get('vendor') ?? '',
      dateFrom: params.get('dateFrom') ?? '',
      dateTo: params.get('dateTo') ?? '',
    },
    page: Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1,
    pageSize: [10, 25, 50].includes(rawPageSize) ? rawPageSize : 10,
    sortBy: parsedSortBy.success ? parsedSortBy.data : 'created_at',
    sortDir: parsedSortDir.success ? parsedSortDir.data : 'desc',
  };
}

export function HistoryPage({ resetNonce }: HistoryPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { filters, page, pageSize, sortBy, sortDir } = readFiltersFromParams(searchParams);

  const [draftOverride, setDraftOverride] = useState<{
    baseSearch: string;
    value: string;
  } | null>(null);
  const searchDraft =
    draftOverride && draftOverride.baseSearch === filters.search
      ? draftOverride.value
      : filters.search;
  const pendingSearchUpdate =
    draftOverride &&
    draftOverride.baseSearch === filters.search &&
    draftOverride.value !== filters.search
      ? draftOverride.value
      : null;
  const [runsData, setRunsData] = useState<ListRunsResponse | null>(null);
  const [stats, setStats] = useState<RunStats | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [exportError, setExportError] = useState<{ code?: string; message: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [vendorReloadNonce, setVendorReloadNonce] = useState(0);

  useResourceInvalidation('runs', () => {
    setReloadNonce((n) => n + 1);
  });
  useResourceInvalidation('vendors', () => {
    setVendorReloadNonce((n) => n + 1);
  });

  // Load static vendor reference directory only on initial mount, demo reset, or vendor mutation.
  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    fetchVendors(controller.signal)
      .then((vendorsRes) => {
        if (!active) return;
        setVendors(vendorsRes.items);
      })
      .catch(() => {
        // Primary connectivity errors are surfaced by the runs query below.
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [resetNonce, vendorReloadNonce]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    fetchStats(controller.signal)
      .then((nextStats) => {
        if (!active) return;
        setStats(nextStats);
      })
      .catch(() => {
        // Primary connectivity errors are surfaced by fetchRunsList below.
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [resetNonce, reloadNonce]);

  // Debounce free-text search input before updating URL query params and fetching filtered runs.
  useEffect(() => {
    if (pendingSearchUpdate === null) return;
    const timer = setTimeout(() => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (pendingSearchUpdate) {
            next.set('search', pendingSearchUpdate);
          } else {
            next.delete('search');
          }
          next.delete('page');
          return next;
        },
        { replace: true },
      );
      setDraftOverride(null);
    }, 250);
    return () => {
      clearTimeout(timer);
    };
  }, [pendingSearchUpdate, setSearchParams]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    fetchRunsList(
      {
        decision: filters.decision || undefined,
        status: filters.status || undefined,
        vendor: filters.vendor || undefined,
        dateFrom: filters.dateFrom || undefined,
        dateTo: filters.dateTo || undefined,
        search: filters.search.trim() || undefined,
        sortBy,
        sortDir,
        page,
        pageSize,
      },
      controller.signal,
    )
      .then((listRes) => {
        if (!active) return;
        setRunsData(listRes);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({
            message: err instanceof Error ? err.message : 'Could not load invoice history',
          });
        }
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    filters.decision,
    filters.status,
    filters.vendor,
    filters.dateFrom,
    filters.dateTo,
    filters.search,
    pageSize,
    sortBy,
    sortDir,
    page,
    resetNonce,
    reloadNonce,
  ]);

  const updateSearchParams = (
    nextFilters: HistoryFiltersValue,
    nextPage: number,
    nextSortBy: RunSortField = sortBy,
    nextSortDir: SortDirection = sortDir,
    nextPageSize: number = pageSize,
  ) => {
    const next = new URLSearchParams();
    if (nextFilters.search) next.set('search', nextFilters.search);
    if (nextFilters.decision) next.set('decision', nextFilters.decision);
    if (nextFilters.status) next.set('status', nextFilters.status);
    if (nextFilters.vendor) next.set('vendor', nextFilters.vendor);
    if (nextFilters.dateFrom) next.set('dateFrom', nextFilters.dateFrom);
    if (nextFilters.dateTo) next.set('dateTo', nextFilters.dateTo);
    if (nextPageSize !== 10) next.set('pageSize', String(nextPageSize));
    if (nextSortBy !== 'created_at') next.set('sortBy', nextSortBy);
    if (nextSortDir !== 'desc') next.set('sortDir', nextSortDir);
    if (nextPage > 1) next.set('page', String(nextPage));
    setSearchParams(next);
  };

  const handleFiltersChange = (next: HistoryFiltersValue) => {
    if (next.search !== searchDraft) {
      setDraftOverride({ baseSearch: filters.search, value: next.search });
      return;
    }
    setDraftOverride(null);
    updateSearchParams(next, 1);
  };

  const handleResetFilters = () => {
    setDraftOverride(null);
    setSearchParams(new URLSearchParams());
  };

  const handleSortChange = (field: RunSortField) => {
    const nextDir: SortDirection =
      sortBy === field
        ? sortDir === 'asc'
          ? 'desc'
          : 'asc'
        : field === 'created_at' || field === 'invoice_total_cents'
          ? 'desc'
          : 'asc';
    updateSearchParams(filters, 1, field, nextDir);
  };

  const handleExportCsv = async () => {
    setExportError(null);
    setExporting(true);
    try {
      await exportRunsCsv({
        decision: filters.decision || 'all',
        status: filters.status || 'all',
        vendor: filters.vendor || undefined,
        dateFrom: filters.dateFrom || undefined,
        dateTo: filters.dateTo || undefined,
        search: filters.search.trim() || undefined,
        sortBy,
        sortDir,
      });
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setExportError({ code: err.code, message: err.message });
      } else {
        setExportError({
          message: err instanceof Error ? err.message : 'Could not export invoice CSV',
        });
      }
    } finally {
      setExporting(false);
    }
  };

  const hasFilters =
    Boolean(filters.search) ||
    Boolean(filters.decision) ||
    Boolean(filters.status) ||
    Boolean(filters.vendor) ||
    Boolean(filters.dateFrom) ||
    Boolean(filters.dateTo);

  const queueCounts: HistoryQueueCounts | null = stats
    ? {
        all: stats.total_runs,
        needsAttention: stats.by_decision['Flag for review'] + stats.by_decision['Request info'],
        approved: stats.by_decision.Approve,
        rejected: stats.by_decision.Reject,
      }
    : null;

  return (
    <div className="flex flex-col gap-4 lg:h-full lg:min-h-0">
      <div className="relative z-20 shrink-0 space-y-4">
        <PageHeader
          title="Invoice history"
          description="Search and filter processed invoices"
          actions={
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  void handleExportCsv();
                }}
                disabled={exporting || loading || (runsData !== null && runsData.total === 0)}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-[13px] font-medium text-slate-800 shadow-xs hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                {exporting ? 'Exporting…' : 'Export CSV'}
              </button>
              <Link
                to="/upload"
                className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                Process invoice
              </Link>
            </div>
          }
        />

        <RunsFilterBar
          value={{ ...filters, search: searchDraft }}
          vendors={vendors}
          counts={queueCounts}
          onChange={handleFiltersChange}
          onReset={handleResetFilters}
        />

        {exportError ? (
          <ErrorBanner
            title="Could not export CSV"
            code={exportError.code}
            message={exportError.message}
            onRetry={() => {
              void handleExportCsv();
            }}
          />
        ) : null}
      </div>

      {error ? (
        <ErrorBanner
          title="Could not load invoice history"
          code={error.code}
          message={error.message}
          onRetry={() => {
            setError(null);
            setReloadNonce((n) => n + 1);
          }}
        />
      ) : loading && !runsData ? (
        <LoadingPanel message="Loading invoice history…" />
      ) : runsData && runsData.items.length === 0 ? (
        <EmptyState
          title={hasFilters ? 'No matching invoices' : 'No invoices processed yet'}
          description={
            hasFilters
              ? 'Try changing or clearing your filters.'
              : 'Upload an invoice PDF or run a sample to get started.'
          }
          action={
            hasFilters ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                Clear filters
              </button>
            ) : (
              <Link
                to="/upload"
                className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                Process invoice
              </Link>
            )
          }
        />
      ) : runsData ? (
        <RunsTable
          items={runsData.items}
          total={runsData.total}
          page={runsData.page}
          pageSize={runsData.pageSize}
          vendorsById={buildVendorLookup(vendors)}
          sortField={sortBy}
          sortDirection={sortDir}
          onSortChange={handleSortChange}
          onPageChange={(nextPage) => updateSearchParams(filters, nextPage)}
          onPageSizeChange={(nextPageSize) =>
            updateSearchParams(filters, 1, sortBy, sortDir, nextPageSize)
          }
        />
      ) : null}
    </div>
  );
}
