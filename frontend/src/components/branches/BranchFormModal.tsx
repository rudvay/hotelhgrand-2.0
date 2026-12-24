import { useEffect, useState, type FormEvent } from "react";
import { Lock, X } from "lucide-react";
import { createAdminBranch, updateAdminBranch } from "../../services/branchesApi.ts";
import type { AdminBranchRecord } from "../../types/api";
import {
  branchRecordToFormValues,
  EMPTY_BRANCH_FORM,
  validateBranchForm,
  type BranchFormErrors,
  type BranchFormValues,
} from "../../utils/branches.ts";
import { Button } from "../common/Button.tsx";

export interface BranchFormModalProps {
  isOpen: boolean;
  branch: AdminBranchRecord | null;
  onClose: () => void;
  onSaved: (branch: AdminBranchRecord, message: string) => void;
}

export function BranchFormModal({ isOpen, branch, onClose, onSaved }: BranchFormModalProps) {
  const isEditing = branch !== null;
  const identityLocked = Boolean(branch?.identity_locked);

  const [values, setValues] = useState<BranchFormValues>(EMPTY_BRANCH_FORM);
  const [errors, setErrors] = useState<BranchFormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setValues(branch ? branchRecordToFormValues(branch) : EMPTY_BRANCH_FORM);
    setErrors({});
    setSubmitError(null);
    setSubmitting(false);
  }, [isOpen, branch]);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validationErrors = validateBranchForm(values, { identityLocked });
    setErrors(validationErrors);
    setSubmitError(null);
    if (Object.keys(validationErrors).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      if (isEditing && branch) {
        const res = await updateAdminBranch(branch.id, {
          ...(identityLocked
            ? {}
            : { name: values.name.trim(), code: values.code.trim().toUpperCase() }),
          city: values.city.trim(),
          state: values.state.trim() || null,
          country: values.country.trim(),
          postal_code: values.postal_code.trim() || null,
          address: values.address.trim() || null,
          phone: values.phone.trim(),
          whatsapp: values.whatsapp.trim() || null,
          email: values.email.trim() || null,
          google_maps_url: values.google_maps_url.trim() || null,
          latitude: (values.latitude ?? "").trim() ? Number(values.latitude.trim()) : null,
          longitude: (values.longitude ?? "").trim() ? Number(values.longitude.trim()) : null,
        });
        onSaved(res.branch, res.message);
      } else {
        const res = await createAdminBranch({
          name: values.name.trim(),
          code: values.code.trim().toUpperCase(),
          city: values.city.trim(),
          state: values.state.trim() || null,
          country: values.country.trim(),
          postal_code: values.postal_code.trim() || null,
          address: values.address.trim() || null,
          phone: values.phone.trim(),
          whatsapp: values.whatsapp.trim() || null,
          email: values.email.trim() || null,
          google_maps_url: values.google_maps_url.trim() || null,
          latitude: (values.latitude ?? "").trim() ? Number(values.latitude.trim()) : null,
          longitude: (values.longitude ?? "").trim() ? Number(values.longitude.trim()) : null,
        });
        onSaved(res.branch, res.message);
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Unable to save branch.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="branch-modal-title">
      <div className="modal-card modal-card-lg">
        <div className="modal-header">
          <div>
            <span className="eyebrow">{isEditing ? `Branch #${branch.id}` : "Expansion Property"}</span>
            <h2 id="branch-modal-title">{isEditing ? `Edit ${branch.name}` : "Create New Branch"}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close modal">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="modal-body" noValidate>
          {identityLocked ? (
            <div className="avail-banner avail-banner-warning" role="note" style={{ marginBottom: "var(--space-3)" }}>
              <div className="avail-banner-title">
                <Lock size={15} aria-hidden="true" />
                <span>Branch identity is protected</span>
              </div>
              <span>
                Branch name and code are locked to preserve historical bookings and property ID #{branch?.id}.
                Contact, address, WhatsApp, and Google Maps details remain editable.
              </span>
            </div>
          ) : null}

          {submitError ? (
            <div className="avail-banner avail-banner-error" role="alert" style={{ marginBottom: "var(--space-3)" }}>
              <span>{submitError}</span>
            </div>
          ) : null}

          <div className="grid grid-2" style={{ gap: "var(--space-3)" }}>
            <div className="field-group">
              <label htmlFor="branch-form-name" className="field-label">Branch Name *</label>
              <input
                id="branch-form-name"
                className="input"
                value={values.name}
                disabled={identityLocked}
                onChange={(e) => setValues({ ...values, name: e.target.value })}
              />
              {errors.name ? <span className="field-error">{errors.name}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-code" className="field-label">Branch Code *</label>
              <input
                id="branch-form-code"
                className="input"
                placeholder="e.g. HGR-KPHB-05"
                value={values.code}
                disabled={identityLocked}
                onChange={(e) => setValues({ ...values, code: e.target.value.toUpperCase() })}
              />
              {errors.code ? <span className="field-error">{errors.code}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-phone" className="field-label">Contact Phone *</label>
              <input
                id="branch-form-phone"
                className="input"
                value={values.phone}
                onChange={(e) => setValues({ ...values, phone: e.target.value })}
              />
              {errors.phone ? <span className="field-error">{errors.phone}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-whatsapp" className="field-label">WhatsApp Number</label>
              <input
                id="branch-form-whatsapp"
                className="input"
                value={values.whatsapp}
                onChange={(e) => setValues({ ...values, whatsapp: e.target.value })}
              />
              {errors.whatsapp ? <span className="field-error">{errors.whatsapp}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-city" className="field-label">City *</label>
              <input
                id="branch-form-city"
                className="input"
                value={values.city}
                onChange={(e) => setValues({ ...values, city: e.target.value })}
              />
              {errors.city ? <span className="field-error">{errors.city}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-state" className="field-label">State</label>
              <input
                id="branch-form-state"
                className="input"
                value={values.state}
                onChange={(e) => setValues({ ...values, state: e.target.value })}
              />
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-country" className="field-label">Country *</label>
              <input
                id="branch-form-country"
                className="input"
                value={values.country}
                onChange={(e) => setValues({ ...values, country: e.target.value })}
              />
              {errors.country ? <span className="field-error">{errors.country}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-postal" className="field-label">Postal Code</label>
              <input
                id="branch-form-postal"
                className="input"
                value={values.postal_code}
                onChange={(e) => setValues({ ...values, postal_code: e.target.value })}
              />
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-email" className="field-label">Branch Email</label>
              <input
                id="branch-form-email"
                type="email"
                className="input"
                value={values.email}
                onChange={(e) => setValues({ ...values, email: e.target.value })}
              />
              {errors.email ? <span className="field-error">{errors.email}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-maps" className="field-label">Google Maps URL</label>
              <input
                id="branch-form-maps"
                type="url"
                className="input"
                placeholder="https://www.google.com/maps/..."
                value={values.google_maps_url}
                onChange={(e) => setValues({ ...values, google_maps_url: e.target.value })}
              />
              {errors.google_maps_url ? <span className="field-error">{errors.google_maps_url}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-latitude" className="field-label">Latitude</label>
              <input
                id="branch-form-latitude"
                type="text"
                inputMode="decimal"
                className="input"
                placeholder="e.g. 17.3257908"
                value={values.latitude ?? ""}
                onChange={(e) => setValues({ ...values, latitude: e.target.value })}
              />
              {errors.latitude ? <span className="field-error">{errors.latitude}</span> : null}
            </div>

            <div className="field-group">
              <label htmlFor="branch-form-longitude" className="field-label">Longitude</label>
              <input
                id="branch-form-longitude"
                type="text"
                inputMode="decimal"
                className="input"
                placeholder="e.g. 78.5574845"
                value={values.longitude ?? ""}
                onChange={(e) => setValues({ ...values, longitude: e.target.value })}
              />
              {errors.longitude ? <span className="field-error">{errors.longitude}</span> : null}
            </div>
          </div>

          <div className="field-group" style={{ marginTop: "var(--space-3)" }}>
            <label htmlFor="branch-form-address" className="field-label">Street Address</label>
            <input
              id="branch-form-address"
              className="input"
              value={values.address}
              onChange={(e) => setValues({ ...values, address: e.target.value })}
            />
          </div>

          <div className="modal-footer" style={{ marginTop: "var(--space-4)" }}>
            <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Saving..." : isEditing ? "Save Branch Changes" : "Create Branch"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
