import { useState, type FormEvent } from 'react';
import type { Vendor, VendorStatus } from '@volt/shared';
import { ApiClientError, updateVendor } from '../../lib/api';
import {
  buildUpdateVendorPayload,
  createVendorFormStateFromVendor,
  type VendorFormState,
} from '../../lib/reference-forms';
import { ModalDialog } from '../common/ModalDialog';
import { VendorFormFields } from './VendorFormFields';

interface EditVendorModalProps {
  vendor: Vendor | null;
  initialStatus?: VendorStatus;
  onClose: () => void;
  onUpdated: (vendor: Vendor) => void;
}

export function EditVendorModal({
  vendor,
  initialStatus,
  onClose,
  onUpdated,
}: EditVendorModalProps) {
  if (!vendor) return null;
  return (
    <EditVendorModalContent
      key={`${vendor.id}-${initialStatus ?? vendor.status}`}
      vendor={vendor}
      initialStatus={initialStatus}
      onClose={onClose}
      onUpdated={onUpdated}
    />
  );
}

function EditVendorModalContent({
  vendor,
  initialStatus,
  onClose,
  onUpdated,
}: {
  vendor: Vendor;
  initialStatus?: VendorStatus;
  onClose: () => void;
  onUpdated: (vendor: Vendor) => void;
}) {
  const [form, setForm] = useState<VendorFormState>(() =>
    createVendorFormStateFromVendor(vendor, initialStatus),
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    setErrorMsg(null);
    const built = buildUpdateVendorPayload(form, vendor);
    if (!built.ok) {
      setErrorMsg(built.error);
      return;
    }

    setSubmitting(true);
    try {
      const result = await updateVendor(vendor.id, built.payload);
      onUpdated(result.vendor);
      onClose();
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Could not update vendor.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      open
      title={`Edit vendor (${vendor.id})`}
      onClose={onClose}
      preventClose={submitting}
    >
      <VendorFormFields
        idPrefix={`edit-vendor-${vendor.id}`}
        form={form}
        submitting={submitting}
        errorMsg={errorMsg}
        submitLabel="Save changes"
        submittingLabel="Saving…"
        onUpdate={(updater) => setForm(updater)}
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        onCancel={onClose}
      />
    </ModalDialog>
  );
}
