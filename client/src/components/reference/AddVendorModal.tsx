import { useState, type FormEvent } from 'react';
import type { SimilarVendorConflictDetails, Vendor } from '@volt/shared';
import { ApiClientError, createVendor } from '../../lib/api';
import {
  buildCreateVendorPayload,
  createEmptyVendorFormState,
  parseSimilarVendorConflict,
  type VendorFormState,
} from '../../lib/reference-forms';
import { ModalDialog } from '../common/ModalDialog';
import { VendorFormFields } from './VendorFormFields';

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
    setForm((prev) => {
      const next = updater(prev);
      if (next.status === 'blocked' && next.taxId !== '') {
        return { ...next, taxId: '' };
      }
      return next;
    });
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
      <VendorFormFields
        idPrefix="vendor"
        form={form}
        submitting={submitting}
        errorMsg={errorMsg}
        submitLabel="Save vendor"
        submittingLabel="Saving…"
        onUpdate={handleUpdateField}
        onSubmit={handleSubmit}
        onCancel={onClose}
        extraAlert={
          similarConflict ? (
            <div
              role="alert"
              className="space-y-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-3 text-[13px] text-amber-950"
            >
              <p className="font-semibold">
                A similar vendor already exists: {similarConflict.closest_vendor.name}. Add
                anyway?
              </p>
              <p className="text-xs text-amber-900">
                Match score: {String(Math.round(similarConflict.score * 100))}% (
                {similarConflict.closest_vendor.id}, status:{' '}
                {similarConflict.closest_vendor.status})
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setSimilarConflict(null)}
                  className="rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  Edit details
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void submitVendor(true)}
                  className="rounded-md bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  {submitting ? 'Adding…' : 'Add anyway'}
                </button>
              </div>
            </div>
          ) : null
        }
      />
    </ModalDialog>
  );
}
