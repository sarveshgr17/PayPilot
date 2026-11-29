import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatTimestamp } from '../lib/format';
import { useRunStream } from '../lib/useRunStream';
import { DecisionBadge, RunStatusBadge } from '../components/common/DecisionBadge';
import { ErrorBanner, LoadingPanel } from '../components/common/StatusState';
import { DecisionSummaryCard } from '../components/run-detail/DecisionSummaryCard';
import { InvoiceFieldsCard } from '../components/run-detail/InvoiceFieldsCard';
import { PdfPreviewPane } from '../components/run-detail/PdfPreviewPane';
import { RulesChecklistCard } from '../components/run-detail/RulesChecklistCard';
import { StageTimeline } from '../components/run-detail/StageTimeline';
import { VendorAndPoMatchCard } from '../components/run-detail/VendorAndPoMatchCard';

type DetailTab = 'all' | 'decision' | 'po_vendor' | 'extracted';

interface RunDetailPageProps {
  resetNonce: number;
}

export function RunDetailPage({ resetNonce }: RunDetailPageProps) {
  const { id = '' } = useParams<{ id: string }>();
  const [activeTab, setActiveTab] = useState<DetailTab>('all');

  const {
    detail,
    livePoBalance,
    streamState,
    connectionState,
    loading,
    error,
    retryLoad,
    reconnectStream,
  } = useRunStream(id, resetNonce);

  if (loading && !detail) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            Invoice Run Detail
          </h1>
          <Link to="/runs" className="text-xs font-medium text-indigo-700 hover:text-indigo-900">
            ← Back to History
          </Link>
        </div>
        <LoadingPanel message={`Loading run ${id} and connecting to live progress stream…`} />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            Invoice Run Detail
          </h1>
          <Link to="/runs" className="text-xs font-medium text-indigo-700 hover:text-indigo-900">
            ← Back to History
          </Link>
        </div>
        <ErrorBanner
          title="Unable to load invoice run"
          code={error?.code}
          message={error?.message ?? 'Run not found'}
          onRetry={retryLoad}
        />
      </div>
    );
  }

  const { run, stage_logs: stageLogs, extracted, normalised, rules } = detail.raw;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="truncate text-xl font-semibold tracking-tight text-slate-900">
              {run.invoice_number_norm ?? run.file_name}
            </h1>
            <DecisionBadge decision={run.decision} status={run.status} />
            <RunStatusBadge status={run.status} />
          </div>
          <p className="mt-1 font-mono text-[11px] text-slate-500">
            Run ID: {run.id} · Submitted {formatTimestamp(run.created_at)}
            {run.completed_at ? ` · Finished ${formatTimestamp(run.completed_at)}` : ''}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Link
            to="/runs"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            History
          </Link>
          <Link
            to="/upload"
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            Process Another
          </Link>
        </div>
      </div>

      {/* 8-Stage Pipeline Progress */}
      <StageTimeline
        stages={streamState.stages}
        stageLogs={stageLogs}
        connectionState={connectionState}
        onReconnect={reconnectStream}
      />

      {/* Split-Screen PDF + Structured Workbench */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <PdfPreviewPane run={run} stageLogs={stageLogs} />
        </div>

        <div className="space-y-5 lg:col-span-7">
          {/* Sub-navigation filter tabs */}
          <div
            className="flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-white p-1.5"
            role="tablist"
            aria-label="Invoice detail views"
          >
            {(
              [
                { id: 'all', label: 'Full Audit View' },
                { id: 'decision', label: 'Decision & 12 Rules' },
                { id: 'po_vendor', label: 'PO & Vendor Match' },
                { id: 'extracted', label: 'Extracted vs. Validated' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'all' || activeTab === 'decision' ? (
            <>
              <DecisionSummaryCard run={run} stageLogs={stageLogs} />
              <RulesChecklistCard rules={rules} />
            </>
          ) : null}

          {activeTab === 'all' || activeTab === 'po_vendor' ? (
            <VendorAndPoMatchCard
              vendorMatch={detail.vendorMatch}
              poMatch={detail.poMatch}
              rules={rules}
              billedLines={run.billed_lines}
              livePoBalance={livePoBalance}
            />
          ) : null}

          {activeTab === 'all' || activeTab === 'extracted' ? (
            <InvoiceFieldsCard
              extracted={extracted}
              normalised={normalised}
              rules={rules}
              lowConfidenceThreshold={run.settings_snapshot.low_confidence_threshold}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
