import { useState, type FormEvent } from 'react';
import type { SimilarVendorConflictDetails, Vendor } from '@paypilot/shared';
import { ApiClientError, createVendor } from '../../lib/api';
import {
  buildCreateVendorPayload,
  createEmptyVendorFormState,
  parseSimilarVendorConflict,
  type VendorFormState,
} from '../../lib/reference-forms';
import { ModalDialog } from '../common/ModalDialog';

interface AddVendorModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (vendor: Vendor) => void;
}

export function AddVendorModal({ open, onClose, onCreated }: AddVendorModalProps) {
  if (!open) return null;
  return <AddVendorModalContent onClose={onClose} onCreated={onCreated} />;
}

function AddVendorModalContent({
  onClose,
  onCreated,
}: Omit<AddVendorModalProps, 'open'>) {
  const [form, setForm] = useState<VendorFormState>(() => createEmptyVendorFormState());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [similarConflict, setSimilarConflict] =
    useState<SimilarVendorConflictDetails | null>(null);

  const submitVendor = async (confirmSimilar: boolean) => {
    setErrorMsg(null);
    const built = buildCreateVendorPayload(form, confirmSimilar);
    if (!built.ok) {
      setErrorMsg(built.error);
      return;
    }

    setSubmitting(true);
    try {
      const result = await createVendor(built.payload);
      onCreated(result.vendor);
      onClose();
    } catch (err) {
      const similar = parseSimilarVendorConflict(err);
      if (similar) {
        setSimilarConflict(similar);
        setErrorMsg(null);
      } else if (err instanceof ApiClientError) {
        setSimilarConflict(null);
        setErrorMsg(err.message);
      } else {
        setSimilarConflict(null);
        setErrorMsg(err instanceof Error ? err.message : 'Could not create vendor.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    void submitVendor(false);
  };

  const handleUpdateField = (updater: (prev: VendorFormState) => VendorFormState) => {
    setForm(updater);
    if (similarConflict) {
      setSimilarConflict(null);
    }
  };

  return (
    <ModalDialog
      open
      title="Add vendor"
      onClose={onClose}
      preventClose={submitting}
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div>
          <label
            htmlFor="vendor-name-input"
            className="block text-xs font-medium text-slate-700"
          >
            Legal name <span className="text-rose-600">*</span>
          </label>
          <input
            id="vendor-name-input"
            type="text"
            value={form.name}
            disabled={submitting}
            onChange={(e) =>
              handleUpdateField((prev) => ({ ...prev, name: e.target.value }))
            }
            placeholder="e.g. Kestrel Robotics Manufacturing Inc"
            maxLength={200}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
          <p className="mt-1 text-[11px] text-slate-500">2 to 200 characters.</p>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <span className="block text-xs font-medium text-slate-700">
              Aliases (optional)
            </span>
            <button
              type="button"
              disabled={submitting || form.aliases.length >= 10}
              onClick={() =>
                handleUpdateField((prev) => ({
                  ...prev,
                  aliases: [...prev.aliases, ''],
                }))
              }
              className="text-xs font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
            >
              + Add alias
            </button>
          </div>

          {form.aliases.length === 0 ? (
            <p className="mt-1 text-[11px] text-slate-500">
              Alternate business names printed on invoices (up to 10).
            </p>
          ) : (
            <div className="mt-1.5 space-y-2">
              {form.aliases.map((alias, idx) => (
                <div key={`alias-${String(idx)}`} className="flex items-center gap-2">
                  <input
                    type="text"
                    aria-label={`Alias ${String(idx + 1)}`}
                    value={alias}
                    disabled={submitting}
                    onChange={(e) =>
                      handleUpdateField((prev) => {
                        const nextAliases = [...prev.aliases];
                        nextAliases[idx] = e.target.value;
                        return { ...prev, aliases: nextAliases };
                      })
                    }
                    placeholder="e.g. Kestrel Robotics"
                    maxLength={200}
                    className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() =>
                      handleUpdateField((prev) => ({
                        ...prev,
                        aliases: prev.aliases.filter((_, i) => i !== idx),
                      }))
                    }
                    className="shrink-0 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <fieldset>
          <legend className="block text-xs font-medium text-slate-700">
            Status <span className="text-rose-600">*</span>
          </legend>
          <div className="mt-1.5 grid grid-cols-2 gap-2">
            {(['approved', 'blocked'] as const).map((option) => (
              <label
                key={option}
                className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
                  form.status === option
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-950'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <input
                  type="radio"
                  name="vendor-status"
                  value={option}
                  checked={form.status === option}
                  disabled={submitting}
                  onChange={() =>
                    handleUpdateField((prev) => ({ ...prev, status: option }))
                  }
                  className="text-indigo-600 focus:ring-indigo-500"
                />
                <span className="capitalize">{option}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label
            htmlFor="vendor-tax-id-input"
            className="block text-xs font-medium text-slate-700"
          >
            Tax ID{' '}
            {form.status === 'approved' ? (
              <span className="text-rose-600">*</span>
            ) : (
              <span className="font-normal text-slate-500">(required for approved)</span>
            )}
          </label>
          <input
            id="vendor-tax-id-input"
            type="text"
            value={form.taxId}
            disabled={submitting}
            onChange={(e) =>
              handleUpdateField((prev) => ({ ...prev, taxId: e.target.value }))
            }
            placeholder="e.g. 84-2910475"
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            5 to 20 letters or digits after punctuation removal.
          </p>
        </div>

        {similarConflict ? (
          <div
            role="alert"
            className="space-y-2.5 rounded-md border border-amber-300 bg-amber-50 px-3.5 py-3 text-xs text-amber-950"
          >
            <p className="font-semibold">
              A similar vendor already exists: {similarConflict.closest_vendor.name}. Add
              anyway?
            </p>
            <p className="text-[11px] text-amber-900">
              Match score: {String(Math.round(similarConflict.score * 100))}% (
              {similarConflict.closest_vendor.id}, status:{' '}
              {similarConflict.closest_vendor.status})
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setSimilarConflict(null)}
                className="rounded border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                Edit details
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitVendor(true)}
                className="rounded bg-amber-700 px-3 py-1 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
              >
                {submitting ? 'Adding…' : 'Add anyway'}
              </button>
            </div>
          </div>
        ) : null}

        {errorMsg ? (
          <div
            role="alert"
            className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
          >
            {errorMsg}
          </div>
        ) : null}

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
          >
            {submitting ? 'Saving…' : 'Save vendor'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
