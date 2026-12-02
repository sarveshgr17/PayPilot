import { useState, type FormEvent } from 'react';
import {
  UpdateSettingsRequestSchema,
  type SettingsMap,
} from '@volt/shared';
import { ApiClientError, fetchSettings, updateSettings } from '../../lib/api';
import { useAsyncResource } from '../../lib/useAsyncResource';
import { ModalDialog } from '../common/ModalDialog';
import { ErrorBanner, LoadingPanel } from '../common/StatusState';

interface SettingsModalProps {
  open: boolean;
  resetNonce: number;
  onClose: () => void;
  onSaved?: (settings: SettingsMap) => void;
}

interface SettingsFormDraft {
  tolerance_bps: string;
  vendor_match_probable_threshold: string;
  vendor_match_lookalike_threshold: string;
  vendor_match_ambiguity_margin: string;
  tax_id_warn_distance: string;
  max_upload_size_mb: string;
  max_pages: string;
}

function toDraft(settings: SettingsMap): SettingsFormDraft {
  return {
    tolerance_bps: String(settings.tolerance_bps),
    vendor_match_probable_threshold: settings.vendor_match_probable_threshold.toFixed(2),
    vendor_match_lookalike_threshold: settings.vendor_match_lookalike_threshold.toFixed(2),
    vendor_match_ambiguity_margin: settings.vendor_match_ambiguity_margin.toFixed(2),
    tax_id_warn_distance: String(settings.tax_id_warn_distance),
    max_upload_size_mb: String(settings.max_upload_size_mb),
    max_pages: String(settings.max_pages),
  };
}

function parseStrictInt(raw: string, min: number, max: number, label: string): number | string {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return `${label} must be a whole number between ${String(min)} and ${String(max)}.`;
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return `${label} must be between ${String(min)} and ${String(max)}.`;
  }
  return value;
}

function parseDecimalRange(
  raw: string,
  min: number,
  max: number,
  label: string,
): number | string {
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (!trimmed || !Number.isFinite(value) || value < min || value > max) {
    return `${label} must be between ${min.toFixed(2)} and ${max.toFixed(2)}.`;
  }
  return value;
}

export function SettingsModal({
  open,
  resetNonce,
  onClose,
  onSaved,
}: SettingsModalProps) {
  if (!open) return null;
  return (
    <SettingsModalContent
      resetNonce={resetNonce}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function SettingsModalContent({
  resetNonce,
  onClose,
  onSaved,
}: Omit<SettingsModalProps, 'open'>) {
  const { data: loadedSettings, error, reload } = useAsyncResource(
    fetchSettings,
    'Could not load rule settings',
    resetNonce,
    { cacheKey: 'settings' },
  );

  const [draftOverride, setDraftOverride] = useState<{
    baseSettings: SettingsMap;
    values: SettingsFormDraft;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const draft: SettingsFormDraft | null = loadedSettings
    ? draftOverride && draftOverride.baseSettings === loadedSettings
      ? draftOverride.values
      : toDraft(loadedSettings)
    : null;

  const updateDraftField = (key: keyof SettingsFormDraft, value: string) => {
    if (!loadedSettings) return;
    setSaveSuccess(false);
    setSaveError(null);
    setDraftOverride((prev) => {
      const currentValues =
        prev && prev.baseSettings === loadedSettings ? prev.values : toDraft(loadedSettings);
      return {
        baseSettings: loadedSettings,
        values: { ...currentValues, [key]: value },
      };
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft || saving) return;

    setSaveError(null);
    setSaveSuccess(false);

    const toleranceBps = parseStrictInt(
      draft.tolerance_bps,
      0,
      5000,
      'PO Amount & Price Tolerance (bps)',
    );
    if (typeof toleranceBps === 'string') {
      setSaveError(toleranceBps);
      return;
    }

    const probable = parseDecimalRange(
      draft.vendor_match_probable_threshold,
      0.5,
      1.0,
      'Vendor Probable Match Threshold',
    );
    if (typeof probable === 'string') {
      setSaveError(probable);
      return;
    }

    const lookalike = parseDecimalRange(
      draft.vendor_match_lookalike_threshold,
      0.3,
      0.99,
      'Vendor Lookalike Flag Threshold',
    );
    if (typeof lookalike === 'string') {
      setSaveError(lookalike);
      return;
    }

    if (lookalike >= probable) {
      setSaveError(
        'Vendor Lookalike Flag Threshold must be strictly less than Vendor Probable Match Threshold.',
      );
      return;
    }

    const ambiguity = parseDecimalRange(
      draft.vendor_match_ambiguity_margin,
      0.0,
      0.5,
      'Vendor Ambiguity Margin',
    );
    if (typeof ambiguity === 'string') {
      setSaveError(ambiguity);
      return;
    }

    const taxWarnDistance = parseStrictInt(
      draft.tax_id_warn_distance,
      0,
      5,
      'Tax ID OCR Warn Edit Distance',
    );
    if (typeof taxWarnDistance === 'string') {
      setSaveError(taxWarnDistance);
      return;
    }

    const maxUploadSizeMb = parseStrictInt(
      draft.max_upload_size_mb,
      1,
      100,
      'Max PDF Upload Size (MB)',
    );
    if (typeof maxUploadSizeMb === 'string') {
      setSaveError(maxUploadSizeMb);
      return;
    }

    const maxPages = parseStrictInt(draft.max_pages, 1, 200, 'Max PDF Pages');
    if (typeof maxPages === 'string') {
      setSaveError(maxPages);
      return;
    }

    const parsed = UpdateSettingsRequestSchema.safeParse({
      tolerance_bps: toleranceBps,
      vendor_match_probable_threshold: probable,
      vendor_match_lookalike_threshold: lookalike,
      vendor_match_ambiguity_margin: ambiguity,
      tax_id_warn_distance: taxWarnDistance,
      max_upload_size_mb: maxUploadSizeMb,
      max_pages: maxPages,
    });
    if (!parsed.success) {
      setSaveError(parsed.error.issues[0]?.message ?? 'Invalid settings values.');
      return;
    }

    setSaving(true);
    try {
      const updated = await updateSettings(parsed.data);
      setDraftOverride({ baseSettings: updated, values: toDraft(updated) });
      setSaveSuccess(true);
      onSaved?.(updated);
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setSaveError(err.message);
      } else {
        setSaveError(err instanceof Error ? err.message : 'Could not update settings.');
      }
    } finally {
      setSaving(false);
    }
  };

  const parsedToleranceBps = draft ? Number(draft.tolerance_bps) : 0;
  const tolerancePercentDisplay = Number.isFinite(parsedToleranceBps)
    ? (parsedToleranceBps / 100).toFixed(2)
    : '0.00';

  return (
    <ModalDialog
      open
      title="Rules & Thresholds"
      size="lg"
      onClose={onClose}
      preventClose={saving}
    >
      {error ? (
        <ErrorBanner
          title="Could not load settings"
          code={error.code}
          message={error.message}
          onRetry={reload}
        />
      ) : !draft ? (
        <LoadingPanel message="Loading rule settings…" />
      ) : (
        <form
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
          className="space-y-5"
          noValidate
        >
          {saveSuccess ? (
            <div
              role="status"
              className="rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
            >
              Rules updated — applies to new runs and re-evaluations.
            </div>
          ) : null}

          {saveError ? (
            <div
              role="alert"
              className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
            >
              {saveError}
            </div>
          ) : null}

          <section className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Matching &amp; Tolerance Rules
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Deterministic thresholds used during invoice verification and PO ledger checks.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="setting-tolerance-bps"
                    className="block text-[13px] font-medium text-slate-700"
                  >
                    PO Amount &amp; Price Tolerance (bps)
                  </label>
                  <span className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-blue-800">
                    = {tolerancePercentDisplay}%
                  </span>
                </div>
                <input
                  id="setting-tolerance-bps"
                  type="number"
                  min={0}
                  max={5000}
                  step={1}
                  value={draft.tolerance_bps}
                  disabled={saving}
                  onChange={(e) => updateDraftField('tolerance_bps', e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <p className="mt-1 text-xs text-slate-500">
                  Basis points (0–5000). Example: 200 bps allows up to 2.00% variance against PO caps.
                </p>
              </div>

              <div>
                <label
                  htmlFor="setting-vendor-probable"
                  className="block text-[13px] font-medium text-slate-700"
                >
                  Vendor Probable Match Threshold
                </label>
                <input
                  id="setting-vendor-probable"
                  type="number"
                  min={0.5}
                  max={1.0}
                  step={0.01}
                  value={draft.vendor_match_probable_threshold}
                  disabled={saving}
                  onChange={(e) =>
                    updateDraftField('vendor_match_probable_threshold', e.target.value)
                  }
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <p className="mt-1 text-xs text-slate-500">0.50 to 1.00 similarity score.</p>
              </div>

              <div>
                <label
                  htmlFor="setting-vendor-lookalike"
                  className="block text-[13px] font-medium text-slate-700"
                >
                  Vendor Lookalike Flag Threshold
                </label>
                <input
                  id="setting-vendor-lookalike"
                  type="number"
                  min={0.3}
                  max={0.99}
                  step={0.01}
                  value={draft.vendor_match_lookalike_threshold}
                  disabled={saving}
                  onChange={(e) =>
                    updateDraftField('vendor_match_lookalike_threshold', e.target.value)
                  }
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <p className="mt-1 text-xs text-slate-500">
                  0.30 to 0.99 (must be below Probable Match).
                </p>
              </div>

              <div>
                <label
                  htmlFor="setting-vendor-ambiguity"
                  className="block text-[13px] font-medium text-slate-700"
                >
                  Vendor Ambiguity Margin
                </label>
                <input
                  id="setting-vendor-ambiguity"
                  type="number"
                  min={0.0}
                  max={0.5}
                  step={0.01}
                  value={draft.vendor_match_ambiguity_margin}
                  disabled={saving}
                  onChange={(e) =>
                    updateDraftField('vendor_match_ambiguity_margin', e.target.value)
                  }
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <p className="mt-1 text-xs text-slate-500">0.00 to 0.50 minimum lead between candidates.</p>
              </div>

              <div>
                <label
                  htmlFor="setting-tax-warn-distance"
                  className="block text-[13px] font-medium text-slate-700"
                >
                  Tax ID OCR Warn Edit Distance
                </label>
                <input
                  id="setting-tax-warn-distance"
                  type="number"
                  min={0}
                  max={5}
                  step={1}
                  value={draft.tax_id_warn_distance}
                  disabled={saving}
                  onChange={(e) => updateDraftField('tax_id_warn_distance', e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <p className="mt-1 text-xs text-slate-500">Whole integer 0 to 5 characters.</p>
              </div>
            </div>
          </section>

          <section className="space-y-3 border-t border-slate-200 pt-4">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Intake Limits
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Server validation caps applied to incoming invoice PDFs.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="setting-max-upload-mb"
                  className="block text-[13px] font-medium text-slate-700"
                >
                  Max PDF Upload Size (MB)
                </label>
                <input
                  id="setting-max-upload-mb"
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={draft.max_upload_size_mb}
                  disabled={saving}
                  onChange={(e) => updateDraftField('max_upload_size_mb', e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <p className="mt-1 text-xs text-slate-500">Integer 1 to 100 MB.</p>
              </div>

              <div>
                <label
                  htmlFor="setting-max-pages"
                  className="block text-[13px] font-medium text-slate-700"
                >
                  Max PDF Pages
                </label>
                <input
                  id="setting-max-pages"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  value={draft.max_pages}
                  disabled={saving}
                  onChange={(e) => updateDraftField('max_pages', e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <p className="mt-1 text-xs text-slate-500">Integer 1 to 200 pages.</p>
              </div>
            </div>
          </section>

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save rules'}
            </button>
          </div>
        </form>
      )}
    </ModalDialog>
  );
}
