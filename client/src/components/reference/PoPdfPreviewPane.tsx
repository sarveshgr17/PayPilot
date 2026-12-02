import { useEffect, useState } from 'react';
import { formatBytes } from '../../lib/format';

interface PoPdfPreviewPaneProps {
  file: File | null;
  fileName: string;
  pageCount: number;
}

/**
 * Renders a sticky client-side PDF object URL preview alongside PO review inputs.
 */
export function PoPdfPreviewPane({
  file,
  fileName,
  pageCount,
}: PoPdfPreviewPaneProps) {
  const [blobEntry, setBlobEntry] = useState<{ file: File; url: string } | null>(null);

  useEffect(() => {
    if (!file || typeof URL.createObjectURL !== 'function') {
      return;
    }

    let active = true;
    const url = URL.createObjectURL(file);
    void Promise.resolve().then(() => {
      if (active) {
        setBlobEntry({ file, url });
      }
    });

    return () => {
      active = false;
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const blobUrl = file && blobEntry?.file === file ? blobEntry.url : null;

  return (
    <section className="flex min-h-[65vh] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)] lg:sticky lg:top-0">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-slate-900">
            Source purchase order PDF
          </h3>
          <p className="mt-0.5 truncate font-mono text-xs tabular-nums text-slate-500">
            {fileName} · {String(pageCount)} {pageCount === 1 ? 'page' : 'pages'}
            {file ? ` · ${formatBytes(file.size)}` : ''}
          </p>
        </div>

        {blobUrl ? (
          <a
            href={blobUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            Open PDF in new tab
          </a>
        ) : null}
      </div>

      {blobUrl ? (
        <div className="flex-1 bg-slate-100">
          <iframe
            title="Uploaded purchase order PDF"
            src={blobUrl}
            className="h-full min-h-[60vh] w-full border-0"
          />
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center bg-slate-100/80 px-6 py-10 text-center">
          <p className="text-sm font-medium text-slate-700">PDF preview unavailable</p>
          <p className="mt-1 text-xs text-slate-500">
            Upload a local PDF file to inspect it side-by-side while reviewing fields.
          </p>
        </div>
      )}
    </section>
  );
}
