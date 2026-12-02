import type { FormEvent, ReactNode } from 'react';
import {
  generateStableRowKey,
  type VendorAliasRow,
  type VendorFormState,
} from '../../lib/reference-forms';

interface VendorFormFieldsProps {
  idPrefix: string;
  form: VendorFormState;
  submitting: boolean;
  errorMsg: string | null;
  submitLabel: string;
  submittingLabel: string;
  onUpdate: (updater: (prev: VendorFormState) => VendorFormState) => void;
  onSubmit: (e: FormEvent) => void;
  onCancel: () => void;
  extraAlert?: ReactNode;
}

function normalizeAliasRows(
  aliases: VendorFormState['aliases'],
): VendorAliasRow[] {
  return aliases.map((entry, idx) =>
    typeof entry === 'string'
      ? { key: `legacy-alias-${String(idx)}`, value: entry }
      : entry,
  );
}

/**
 * Shared vendor form controls (legal name, aliases with stable keys, status, tax ID).
 */
export function VendorFormFields({
  idPrefix,
  form,
  submitting,
  errorMsg,
  submitLabel,
  submittingLabel,
  onUpdate,
  onSubmit,
  onCancel,
  extraAlert,
}: VendorFormFieldsProps) {
  const aliasRows = normalizeAliasRows(form.aliases);

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div>
        <label
          htmlFor={`${idPrefix}-name-input`}
          className="block text-[13px] font-medium text-slate-700"
        >
          Legal name <span className="text-rose-600">*</span>
        </label>
        <input
          id={`${idPrefix}-name-input`}
          type="text"
          value={form.name}
          disabled={submitting}
          onChange={(e) => onUpdate((prev) => ({ ...prev, name: e.target.value }))}
          placeholder="e.g. Kestrel Robotics Manufacturing Inc"
          maxLength={200}
          className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
        />
        <p className="mt-1 text-xs text-slate-500">2 to 200 characters.</p>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <span className="block text-[13px] font-medium text-slate-700">
            Aliases (optional)
          </span>
          <button
            type="button"
            disabled={submitting || aliasRows.length >= 10}
            onClick={() =>
              onUpdate((prev) => ({
                ...prev,
                aliases: [
                  ...normalizeAliasRows(prev.aliases),
                  { key: generateStableRowKey('alias'), value: '' },
                ],
              }))
            }
            className="rounded text-[13px] font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-40"
          >
            + Add alias
          </button>
        </div>

        {aliasRows.length === 0 ? (
          <p className="mt-1 text-xs text-slate-500">
            Alternate business names printed on invoices (up to 10).
          </p>
        ) : (
          <div className="mt-1.5 space-y-2">
            {aliasRows.map((row, idx) => (
              <div key={row.key} className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label={`Alias ${String(idx + 1)}`}
                  value={row.value}
                  disabled={submitting}
                  onChange={(e) =>
                    onUpdate((prev) => {
                      const nextRows = [...normalizeAliasRows(prev.aliases)];
                      const current = nextRows[idx];
                      if (current) {
                        nextRows[idx] = { ...current, value: e.target.value };
                      }
                      return { ...prev, aliases: nextRows };
                    })
                  }
                  placeholder="e.g. Kestrel Robotics"
                  maxLength={200}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() =>
                    onUpdate((prev) => ({
                      ...prev,
                      aliases: normalizeAliasRows(prev.aliases).filter(
                        (item) => item.key !== row.key,
                      ),
                    }))
                  }
                  className="shrink-0 rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <fieldset>
        <legend className="block text-[13px] font-medium text-slate-700">
          Status <span className="text-rose-600">*</span>
        </legend>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          {(['approved', 'blocked'] as const).map((option) => (
            <label
              key={option}
              className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-[13px] font-medium transition-colors ${
                form.status === option
                  ? 'border-blue-600 bg-blue-50/75 text-blue-950'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <input
                type="radio"
                name={`${idPrefix}-status`}
                value={option}
                checked={form.status === option}
                disabled={submitting}
                onChange={() => onUpdate((prev) => ({ ...prev, status: option }))}
                className="accent-blue-600 text-blue-600 focus:ring-blue-600"
              />
              <span className="capitalize">{option}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {form.status === 'approved' ? (
        <div>
          <label
            htmlFor={`${idPrefix}-tax-id-input`}
            className="block text-[13px] font-medium text-slate-700"
          >
            Tax ID <span className="text-rose-600">*</span>
          </label>
          <input
            id={`${idPrefix}-tax-id-input`}
            type="text"
            value={form.taxId}
            disabled={submitting}
            onChange={(e) => onUpdate((prev) => ({ ...prev, taxId: e.target.value }))}
            placeholder="e.g. 84-2910475"
            className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
          <p className="mt-1 text-xs text-slate-500">
            5 to 20 letters or digits after punctuation removal.
          </p>
        </div>
      ) : null}

      {extraAlert}

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-800"
        >
          {errorMsg}
        </div>
      ) : null}

      <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
        <button
          type="button"
          disabled={submitting}
          onClick={onCancel}
          className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
        >
          {submitting ? submittingLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}
