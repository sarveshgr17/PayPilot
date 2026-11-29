import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  DecisionSchema,
  RunStatusSchema,
  type ListRunsResponse,
  type Vendor,
} from '@paypilot/shared';
import {
  ApiClientError,
  fetchRunsList,
  fetchVendors,
} from '../lib/api';
import { buildVendorLookup } from '../lib/format';
import type { HistorySortField, SortDirection } from '../lib/history-sort';
import {
  RunsFilterBar,
  type HistoryFiltersValue,
} from '../components/history/RunsFilterBar';
import { RunsTable } from '../components/history/RunsTable';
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
} {
  const rawDecision = params.get('decision') ?? '';
  const parsedDecision = DecisionSchema.safeParse(rawDecision);
  const rawStatus = params.get('status') ?? '';
  const parsedStatus = RunStatusSchema.safeParse(rawStatus);
  const rawPage = Number.parseInt(params.get('page') ?? '1', 10);
  const rawPageSize = Number.parseInt(params.get('pageSize') ?? '20', 10);

  return {
    filters: {
      search: params.get('search') ?? '',
      decision: parsedDecision.success ? parsedDecision.data : '',
      status: parsedStatus.success ? parsedStatus.data : '',
      vendor: params.get('vendor') ?? '',
      dateFrom: params.get('dateFrom') ?? '',
      dateTo: params.get('dateTo') ?? '',
      pageSize: [20, 50, 100].includes(rawPageSize) ? rawPageSize : 20,
    },
    page: Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1,
  };
}

export function HistoryPage({ resetNonce }: HistoryPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { filters, page } = readFiltersFromParams(searchParams);

  const [searchDraft, setSearchDraft] = useState(filters.search);
  const [runsData, setRunsData] = useState<ListRunsResponse | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [sortField, setSortField] = useState<HistorySortField>('created_at');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

  // Load static vendor reference directory only on initial mount or demo reset.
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
  }, [resetNonce]);

  // Debounce free-text search input before updating URL query params and fetching filtered runs.
  useEffect(() => {
    if (searchDraft === filters.search) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(searchParams);
      if (searchDraft) {
        next.set('search', searchDraft);
      } else {
        next.delete('search');
      }
      next.delete('page');
      setSearchParams(next, { replace: true });
    }, 250);
    return () => {
      clearTimeout(timer);
    };
  }, [searchDraft, filters.search, searchParams, setSearchParams]);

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
        page,
        pageSize: filters.pageSize,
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
            message: err instanceof Error ? err.message : 'Unable to load invoice history',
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
    filters.pageSize,
    page,
    resetNonce,
    reloadNonce,
  ]);

  const updateSearchParams = (nextFilters: HistoryFiltersValue, nextPage: number) => {
    const next = new URLSearchParams();
    if (nextFilters.search) next.set('search', nextFilters.search);
    if (nextFilters.decision) next.set('decision', nextFilters.decision);
    if (nextFilters.status) next.set('status', nextFilters.status);
    if (nextFilters.vendor) next.set('vendor', nextFilters.vendor);
    if (nextFilters.dateFrom) next.set('dateFrom', nextFilters.dateFrom);
    if (nextFilters.dateTo) next.set('dateTo', nextFilters.dateTo);
    if (nextFilters.pageSize !== 20) next.set('pageSize', String(nextFilters.pageSize));
    if (nextPage > 1) next.set('page', String(nextPage));
    setSearchParams(next);
  };

  const handleFiltersChange = (next: HistoryFiltersValue) => {
    if (next.search !== searchDraft) {
      setSearchDraft(next.search);
      return;
    }
    updateSearchParams(next, 1);
  };

  const handleResetFilters = () => {
    setSearchDraft('');
    setSearchParams(new URLSearchParams());
  };

  const handleSortChange = (field: HistorySortField) => {
    if (sortField === field) {
      setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDirection(field === 'created_at' || field === 'invoice_total_cents' ? 'desc' : 'asc');
    }
  };

  const hasFilters =
    Boolean(filters.search) ||
    Boolean(filters.decision) ||
    Boolean(filters.status) ||
    Boolean(filters.vendor) ||
    Boolean(filters.dateFrom) ||
    Boolean(filters.dateTo);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            Invoice Processing History
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Filterable audit ledger of uploaded, sample, and seeded invoice runs
          </p>
        </div>

        <Link
          to="/upload"
          className="self-start rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 sm:self-auto"
        >
          Process Invoice
        </Link>
      </div>

      <RunsFilterBar
        value={{ ...filters, search: searchDraft }}
        vendors={vendors}
        onChange={handleFiltersChange}
        onReset={handleResetFilters}
      />

      {error ? (
        <ErrorBanner
          title="Failed to load invoice history"
          code={error.code}
          message={error.message}
          onRetry={() => {
            setError(null);
            setReloadNonce((n) => n + 1);
          }}
        />
      ) : loading && !runsData ? (
        <LoadingPanel message="Fetching processed runs from SQLite…" />
      ) : runsData && runsData.items.length === 0 ? (
        <EmptyState
          title={hasFilters ? 'No runs match the active filters' : 'No invoices processed yet'}
          description={
            hasFilters
              ? 'Adjust or clear your search, date range, vendor, or decision filters.'
              : 'Upload a vendor PDF or submit any bundled sample scenario to begin.'
          }
          action={
            hasFilters ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Reset Filters
              </button>
            ) : (
              <Link
                to="/upload"
                className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
              >
                Process Invoice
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
          sortField={sortField}
          sortDirection={sortDirection}
          onSortChange={handleSortChange}
          onPageChange={(nextPage) => updateSearchParams(filters, nextPage)}
        />
      ) : null}
    </div>
  );
}
