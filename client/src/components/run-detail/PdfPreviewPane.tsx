import type { RunRecord, StageLogRecord } from '@volt/shared';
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
    <section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)] lg:sticky lg:top-6">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-slate-900">
            Invoice document
          </h2>
          <p className="mt-0.5 truncate font-mono text-xs text-slate-500">
            {run.file_name}
          </p>
        </div>

        {previewAllowed ? (
          <a
            href={pdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-3 shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            Open PDF
          </a>
        ) : (
          <span className="ml-3 shrink-0 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-800">
            Preview unavailable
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
        <div className="flex min-h-[320px] flex-col items-center justify-center bg-slate-100/80 px-6 py-10 text-center">
          <div className="max-w-sm rounded-xl border border-rose-200 bg-white p-5 shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
            <h3 className="text-sm font-semibold text-rose-900">
              PDF preview unavailable
            </h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-slate-600">
              This file failed initial checks, so it cannot be previewed here.
            </p>
            {intakeFailureReason ? (
              <p className="mt-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 font-mono text-xs text-rose-900">
                {intakeFailureReason}
              </p>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
