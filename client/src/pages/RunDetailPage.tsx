import { useRef, useState, type ReactNode, type Ref } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiClientError, rerunInvoiceRun } from '../lib/api';
import {
  formatAuditTrailSummary,
  formatChecksSummary,
  formatInvoiceDetailsSummary,
  formatTimestamp,
  formatVendorPoSummary,
} from '../lib/format';
import { useRunStream } from '../lib/useRunStream';
import { DecisionBadge } from '../components/common/DecisionBadge';
import { MoneyText } from '../components/common/MoneyText';
import { EmptyState, ErrorBanner, LoadingPanel } from '../components/common/StatusState';
import { DecisionSummaryCard } from '../components/run-detail/DecisionSummaryCard';
import { InvoiceFieldsCard } from '../components/run-detail/InvoiceFieldsCard';
import { PdfPreviewPane } from '../components/run-detail/PdfPreviewPane';
import { ProgressStepper } from '../components/run-detail/ProgressStepper';
import { RulesChecklistCard } from '../components/run-detail/RulesChecklistCard';
import { StageTimeline } from '../components/run-detail/StageTimeline';
import { VendorAndPoMatchCard } from '../components/run-detail/VendorAndPoMatchCard';

interface RunDetailPageProps {
  resetNonce: number;
}

interface AuditorDropdownProps {
  id: string;
  title: string;
  summary: string;
  detailsRef?: Ref<HTMLDetailsElement>;
  children: ReactNode;
}

function AuditorDropdown({ id, title, summary, detailsRef, children }: AuditorDropdownProps) {
  return (
    <details id={id} ref={detailsRef} className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:justify-between sm:gap-4">
          <span className="text-sm font-semibold text-slate-900">{title}</span>
          <span className="mt-0.5 block text-[13px] text-slate-500 sm:mt-0 sm:text-right">
            {summary}
          </span>
        </div>
        <svg
          className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
            clipRule="evenodd"
          />
        </svg>
      </summary>
      <div className="border-t border-slate-200 bg-slate-100/75 p-4 sm:p-5">{children}</div>
    </details>
  );
}

export function RunDetailPage({ resetNonce }: RunDetailPageProps) {
  const { id = '' } = useParams<{ id: string }>();
  const checksDetailsRef = useRef<HTMLDetailsElement | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<{ code?: string; message: string } | null>(null);

  const {
    detail,
    livePoBalance,
    streamState,
    connectionState,
    loading,
    clearedByReset,
    error,
    retryLoad,
    reconnectStream,
    restartFromRerun,
  } = useRunStream(id, resetNonce);

  const handleOpenChecks = () => {
    const el = checksDetailsRef.current;
    if (!el) return;
    el.open = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const summaryEl = el.querySelector('summary');
    summaryEl?.focus({ preventScroll: true });
  };

  if (loading && !detail) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">Invoice check</h1>
          <Link
            to="/runs"
            className="rounded text-[13px] font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            ← Back to history
          </Link>
        </div>
        <LoadingPanel message="Loading run…" />
      </div>
    );
  }

  if (clearedByReset) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">Invoice check</h1>
          <Link
            to="/runs"
            className="rounded text-[13px] font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            ← Back to history
          </Link>
        </div>
        <EmptyState
          title="Run cleared by demo reset"
          description="This invoice run was removed when the workspace was restored to seeded demo data."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <Link
                to="/runs"
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                Browse demo history
              </Link>
              <Link
                to="/upload"
                className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                Process invoice
              </Link>
            </div>
          }
        />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">Invoice check</h1>
          <Link
            to="/runs"
            className="rounded text-[13px] font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            ← Back to history
          </Link>
        </div>
        <ErrorBanner
          title="Could not load invoice"
          code={error?.code}
          message={error?.message ?? 'Invoice not found'}
          onRetry={retryLoad}
        />
      </div>
    );
  }

  const { run, stage_logs: stageLogs, extracted, normalised, rules } = detail.raw;
  const isInProgress = run.status === 'queued' || run.status === 'running';
  const canRerun = run.status === 'completed' || run.status === 'failed';

  const handleRerun = async () => {
    setRerunError(null);
    setRerunning(true);
    try {
      const updatedRun = await rerunInvoiceRun(run.id);
      restartFromRerun(updatedRun);
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setRerunError({ code: err.code, message: err.message });
      } else {
        setRerunError({
          message: err instanceof Error ? err.message : 'Could not re-evaluate run',
        });
      }
    } finally {
      setRerunning(false);
    }
  };

  const vendorDisplay =
    detail.vendorMatch?.matched_vendor?.name ??
    extracted?.vendor_name.value ??
    run.vendor_name_norm ??
    (isInProgress ? 'Reading vendor…' : 'Unmatched vendor');

  const invoiceNumberDisplay =
    run.invoice_number_norm ??
    extracted?.invoice_number.value ??
    (isInProgress ? 'Reading…' : 'Missing invoice #');

  const headerCurrency = normalised?.currency_iso ?? detail.poMatch?.po?.currency ?? 'USD';
  const headerTotalCents = run.invoice_total_cents ?? normalised?.total_cents ?? null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-[0_1px_2px_rgba(17,24,39,0.04)] sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 className="break-words text-xl font-semibold tracking-tight text-slate-900">
              {vendorDisplay}
            </h1>
            <DecisionBadge decision={run.decision} status={run.status} />
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-600">
            <span>
              Invoice{' '}
              <span className="font-mono font-semibold tabular-nums text-slate-900">
                {invoiceNumberDisplay}
              </span>
            </span>
            <span>
              Total{' '}
              <MoneyText
                cents={headerTotalCents}
                currency={headerCurrency}
                className="font-semibold text-slate-900"
              />
            </span>
          </div>

          <p className="mt-1 font-mono text-xs tabular-nums text-slate-500">
            {run.file_name} · Submitted {formatTimestamp(run.created_at)}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {canRerun ? (
            <button
              type="button"
              disabled={rerunning}
              onClick={() => {
                void handleRerun();
              }}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-800 shadow-xs hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              {rerunning ? 'Re-evaluating…' : 'Re-evaluate Run'}
            </button>
          ) : null}
          <Link
            to="/runs"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            History
          </Link>
          <Link
            to="/upload"
            className="rounded-md bg-blue-600 px-3.5 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            Process another
          </Link>
        </div>
      </header>

      {rerunError ? (
        <ErrorBanner
          title="Could not re-evaluate run"
          code={rerunError.code}
          message={rerunError.message}
          onRetry={() => {
            void handleRerun();
          }}
        />
      ) : null}

      {/* Compact 8-Step Progress Stepper */}
      <ProgressStepper
        run={run}
        stages={streamState.stages}
        connectionState={connectionState}
        onReconnect={reconnectStream}
      />

      {/* Primary Answer + Source PDF Side-by-Side */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <PdfPreviewPane run={run} stageLogs={stageLogs} />
        </div>

        <div className="lg:col-span-7">
          <DecisionSummaryCard
            run={run}
            stageLogs={stageLogs}
            rules={rules}
            vendorMatch={detail.vendorMatch}
            poMatch={detail.poMatch}
            onOpenChecks={handleOpenChecks}
          />
        </div>
      </div>

      {/* Auditor Detail Dropdowns (Collapsed by Default) */}
      <section
        className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)]"
        aria-label="Detailed checks and audit evidence"
      >
        <AuditorDropdown
          id="checks-performed-details"
          detailsRef={checksDetailsRef}
          title="Checks performed"
          summary={formatChecksSummary(rules, run.status)}
        >
          <RulesChecklistCard rules={rules} />
        </AuditorDropdown>

        <AuditorDropdown
          id="vendor-po-match-details"
          title="Vendor and PO match"
          summary={formatVendorPoSummary({
            run,
            extracted,
            vendorMatch: detail.vendorMatch,
            poMatch: detail.poMatch,
          })}
        >
          <VendorAndPoMatchCard
            vendorMatch={detail.vendorMatch}
            poMatch={detail.poMatch}
            rules={rules}
            billedLines={run.billed_lines}
            livePoBalance={livePoBalance}
          />
        </AuditorDropdown>

        <AuditorDropdown
          id="invoice-details-dropdown"
          title="Invoice details"
          summary={formatInvoiceDetailsSummary({
            status: run.status,
            extracted,
            normalised,
            currency: detail.poMatch?.po?.currency,
          })}
        >
          <InvoiceFieldsCard
            extracted={extracted}
            normalised={normalised}
            rules={rules}
            lowConfidenceThreshold={run.settings_snapshot.low_confidence_threshold}
          />
        </AuditorDropdown>

        <AuditorDropdown
          id="audit-trail-details"
          title="Audit trail"
          summary={formatAuditTrailSummary({
            run,
            stages: streamState.stages,
          })}
        >
          <StageTimeline
            runId={run.id}
            stages={streamState.stages}
            stageLogs={stageLogs}
            connectionState={connectionState}
            onReconnect={reconnectStream}
          />
        </AuditorDropdown>
      </section>
    </div>
  );
}
