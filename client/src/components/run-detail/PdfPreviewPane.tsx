import type { RunRecord, StageLogRecord } from '@paypilot/shared';
import { getRunPdfUrl } from '../../lib/api';
import { canPreviewRunPdf } from '../../lib/format';

interface PdfPreviewPaneProps {
  run: RunRecord;
  stageLogs?: ReadonlyArray<StageLogRecord>;
}

export function PdfPreviewPane({ run, stageLogs = [] }: PdfPreviewPaneProps) {
  const pdfUrl = getRunPdfUrl(run.id);
  const previewAllowed = canPreviewRunPdf(run, stageLogs);
  const intakeLog = stageLogs.find((log) => log.stage === 'intake');
  const intakeFailureReason = intakeLog?.error ?? run.error_message;

  return (
    <section className="flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white lg:sticky lg:top-6">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-slate-900">
            Source Document: {run.file_name}
          </h2>
          <p className="mt-0.5 font-mono text-[11px] text-slate-500">
            Origin: {run.origin} · SHA-256:{' '}
            {run.file_hash ? `${run.file_hash.slice(0, 12)}…` : 'pending'}
          </p>
        </div>

        {previewAllowed ? (
          <a
            href={pdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-3 shrink-0 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Open PDF
          </a>
        ) : (
          <span className="ml-3 shrink-0 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-800">
            Preview disabled
          </span>
        )}
      </div>

      {previewAllowed ? (
        <div className="bg-slate-100">
          <iframe
            src={pdfUrl}
            title={`PDF preview for ${run.file_name}`}
            className="h-[620px] w-full border-0"
          />
        </div>
      ) : (
        <div className="flex min-h-[320px] flex-col items-center justify-center bg-slate-50 px-6 py-10 text-center">
          <div className="max-w-sm rounded-lg border border-rose-200 bg-white p-5 shadow-xs">
            <h3 className="text-sm font-semibold text-rose-900">
              Inline PDF Preview Unavailable
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              Stage 1 intake validation rejected this file, so browser rendering is skipped.
            </p>
            {intakeFailureReason ? (
              <p className="mt-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 font-mono text-[11px] text-rose-900">
                {intakeFailureReason}
              </p>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
