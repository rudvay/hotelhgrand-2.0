import { Eye, EyeOff, Save, UserPlus, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { createBranchManager, updateBranchManager } from "../../services/staffApi.ts";
import type { BranchManagerRecord, PublicBranch } from "../../types/api";
import {
  createInitialStaffManagerFormState,
  validateAndBuildStaffManagerPayload,
  type StaffManagerFormErrors,
  type StaffManagerFormState,
} from "../../utils/staffManagement.ts";
import { DEFAULT_PHONE_COUNTRY } from "../../utils/authValidation.ts";
import { Button } from "../common/Button.tsx";
import { PhoneNumberField } from "../common/PhoneNumberField.tsx";

export interface StaffManagerFormModalViewProps {
  isOpen: boolean;
  mode: "create" | "edit";
  manager: BranchManagerRecord | null;
  branches: readonly PublicBranch[];
  form: StaffManagerFormState;
  errors: StaffManagerFormErrors;
  serverError: string | null;
  submitting: boolean;
  showPassword: boolean;
  onChangeField: <K extends keyof StaffManagerFormState>(
    field: K,
    value: StaffManagerFormState[K]
  ) => void;
  onToggleShowPassword: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
}

export function StaffManagerFormModalView({
  isOpen,
  mode,
  manager,
  branches,
  form,
  errors,
  serverError,
  submitting,
  showPassword,
  onChangeField,
  onToggleShowPassword,
  onSubmit,
  onClose,
}: StaffManagerFormModalViewProps) {
  if (!isOpen) {
    return null;
  }

  const isEdit = mode === "edit";
  const hasBranches = branches.length > 0;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className="modal-dialog modal-dialog-md"
        role="dialog"
        aria-modal="true"
        aria-labelledby="staff-manager-modal-title"
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">
              {isEdit ? "Edit Branch Manager" : "New Branch Manager"}
            </span>
            <h2
              id="staff-manager-modal-title"
              style={{ fontSize: "1.35rem", marginTop: "4px" }}
            >
              {isEdit && manager ? `Update ${manager.full_name}` : "Create Branch Manager"}
            </h2>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close manager modal"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={onSubmit} className="modal-body" noValidate>
          {serverError ? (
            <div className="avail-banner avail-banner-error" role="alert">
              {serverError}
            </div>
          ) : null}

          {!hasBranches ? (
            <div className="avail-banner avail-banner-warning" role="status">
              <div className="avail-banner-title">No active branches available</div>
              <span>
                Active branches must be loaded before creating or reassigning a branch manager.
              </span>
            </div>
          ) : null}

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="staff-mgr-full-name" className="field-label">
                Full Name
              </label>
              <input
                id="staff-mgr-full-name"
                type="text"
                className={errors.fullName ? "input input-invalid" : "input"}
                placeholder="e.g. Ananya Rao"
                value={form.fullName}
                onChange={(e) => onChangeField("fullName", e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(errors.fullName)}
                aria-describedby={errors.fullName ? "staff-mgr-full-name-error" : undefined}
                required
              />
              {errors.fullName ? (
                <span id="staff-mgr-full-name-error" className="field-error" role="alert">
                  {errors.fullName}
                </span>
              ) : null}
            </div>

            <div className="field-group">
              <label htmlFor="staff-mgr-email" className="field-label">
                Email Address
              </label>
              <input
                id="staff-mgr-email"
                type="email"
                autoComplete="off"
                className={errors.email ? "input input-invalid" : "input"}
                placeholder="manager@hotelhgrand.in"
                value={form.email}
                onChange={(e) => onChangeField("email", e.target.value)}
                disabled={submitting}
                aria-invalid={Boolean(errors.email)}
                aria-describedby={errors.email ? "staff-mgr-email-error" : undefined}
                required
              />
              {errors.email ? (
                <span id="staff-mgr-email-error" className="field-error" role="alert">
                  {errors.email}
                </span>
              ) : null}
            </div>
          </div>

          <div className="form-grid-2">
            <div className="field-group">
              <label htmlFor="staff-mgr-branch" className="field-label">
                Assigned Branch
              </label>
              <select
                id="staff-mgr-branch"
                className={errors.branchId ? "select input-invalid" : "select"}
                value={form.branchId}
                onChange={(e) => onChangeField("branchId", e.target.value)}
                disabled={submitting || !hasBranches}
                aria-invalid={Boolean(errors.branchId)}
                aria-describedby={errors.branchId ? "staff-mgr-branch-error" : undefined}
                required
              >
                <option value="">Select a branch...</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name} ({branch.code})
                  </option>
                ))}
              </select>
              {errors.branchId ? (
                <span id="staff-mgr-branch-error" className="field-error" role="alert">
                  {errors.branchId}
                </span>
              ) : null}
            </div>

            <div className="field-group">
              <label htmlFor="staff-mgr-phone" className="field-label">
                Phone Number (Optional)
              </label>
              <PhoneNumberField
                id="staff-mgr-phone"
                phone={form.phone}
                phoneCountry={form.phoneCountry ?? DEFAULT_PHONE_COUNTRY}
                disabled={submitting}
                inputClassName={errors.phone ? "input input-invalid" : "input"}
                error={errors.phone}
                errorId="staff-mgr-phone-error"
                onPhoneChange={(val) => onChangeField("phone", val)}
                onCountryChange={(country) => onChangeField("phoneCountry", country)}
              />
              {errors.phone ? (
                <span id="staff-mgr-phone-error" className="field-error" role="alert">
                  {errors.phone}
                </span>
              ) : null}
            </div>
          </div>

          {!isEdit ? (
            <div className="field-group">
              <label htmlFor="staff-mgr-password" className="field-label">
                Initial Password
              </label>
              <div className="search-input-wrap">
                <input
                  id="staff-mgr-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  className={errors.password ? "input input-invalid" : "input"}
                  style={{ paddingRight: "44px" }}
                  placeholder="Minimum 8 characters"
                  value={form.password}
                  onChange={(e) => onChangeField("password", e.target.value)}
                  disabled={submitting}
                  aria-invalid={Boolean(errors.password)}
                  aria-describedby={
                    errors.password ? "staff-mgr-password-error" : "staff-mgr-password-hint"
                  }
                  required
                />
                <button
                  type="button"
                  className="search-clear-btn"
                  onClick={onToggleShowPassword}
                  disabled={submitting}
                  aria-label={showPassword ? "Hide initial password" : "Show initial password"}
                >
                  {showPassword ? (
                    <EyeOff size={16} aria-hidden="true" />
                  ) : (
                    <Eye size={16} aria-hidden="true" />
                  )}
                </button>
              </div>
              {errors.password ? (
                <span id="staff-mgr-password-error" className="field-error" role="alert">
                  {errors.password}
                </span>
              ) : (
                <span id="staff-mgr-password-hint" className="field-hint">
                  Passwords must be 8–128 characters and are hashed securely on the server.
                </span>
              )}
            </div>
          ) : (
            <p className="field-hint">
              Reassigning a manager immediately updates their branch authorization boundary across
              protected APIs.
            </p>
          )}

          <div className="modal-footer">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || !hasBranches}
            >
              {isEdit ? (
                <>
                  <Save size={15} aria-hidden="true" />
                  {submitting ? "Saving..." : "Save Changes"}
                </>
              ) : (
                <>
                  <UserPlus size={15} aria-hidden="true" />
                  {submitting ? "Creating..." : "Create Manager"}
                </>
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface StaffManagerFormModalProps {
  isOpen: boolean;
  manager: BranchManagerRecord | null;
  branches: readonly PublicBranch[];
  onClose: () => void;
  onSaved: (saved: BranchManagerRecord, message: string) => void;
}

export function StaffManagerFormModal({
  isOpen,
  manager,
  branches,
  onClose,
  onSaved,
}: StaffManagerFormModalProps) {
  const mode: "create" | "edit" = manager ? "edit" : "create";
  const [form, setForm] = useState<StaffManagerFormState>(() =>
    createInitialStaffManagerFormState({ manager, branches })
  );
  const [errors, setErrors] = useState<StaffManagerFormErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setForm(createInitialStaffManagerFormState({ manager, branches }));
    setErrors({});
    setServerError(null);
    setShowPassword(false);
  }, [isOpen, manager, branches]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, submitting, onClose]);

  const handleFieldChange = <K extends keyof StaffManagerFormState>(
    field: K,
    value: StaffManagerFormState[K]
  ) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => {
      const errorKey = (field === "phoneCountry" ? "phone" : field) as keyof StaffManagerFormErrors;
      if (!prev[errorKey]) {
        return prev;
      }
      return { ...prev, [errorKey]: undefined };
    });
    if (serverError) {
      setServerError(null);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setServerError(null);

    const validation = validateAndBuildStaffManagerPayload(form, {
      mode,
      existingManager: manager,
      availableBranchIds: branches.map((b) => b.id),
    });

    if (!validation.ok) {
      setErrors(validation.errors);
      if (validation.formError) {
        setServerError(validation.formError);
      }
      return;
    }

    setErrors({});
    setSubmitting(true);
    try {
      if (mode === "edit" && manager && validation.updatePayload) {
        const res = await updateBranchManager(manager.id, validation.updatePayload);
        onSaved(res.branch_manager, res.message);
      } else if (validation.createPayload) {
        const res = await createBranchManager(validation.createPayload);
        onSaved(res.user, res.message);
      }
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : "Unable to save branch manager details."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <StaffManagerFormModalView
      isOpen={isOpen}
      mode={mode}
      manager={manager}
      branches={branches}
      form={form}
      errors={errors}
      serverError={serverError}
      submitting={submitting}
      showPassword={showPassword}
      onChangeField={handleFieldChange}
      onToggleShowPassword={() => setShowPassword((prev) => !prev)}
      onSubmit={handleSubmit}
      onClose={onClose}
    />
  );
}
