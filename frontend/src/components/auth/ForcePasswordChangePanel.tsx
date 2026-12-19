import { KeyRound, ShieldCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useAuth } from "../../context/AuthContext";
import { changeOwnPassword } from "../../services/authApi";
import type { AuthUser } from "../../types/api";
import { Button } from "../common/Button";

export function ForcePasswordChangePanel({ user }: { user: AuthUser }) {
  const { updateUser, logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!currentPassword) {
      setError("Enter your current or temporary password.");
      return;
    }
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters long.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation password do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const resp = await changeOwnPassword(currentPassword, newPassword);
      updateUser?.(resp.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update password.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="section">
      <div className="container" style={{ maxWidth: "560px" }}>
        <div className="card">
          <div className="card-body">
            <div className="detail-badges-row" style={{ marginBottom: "var(--space-3)" }}>
              <span className="badge badge-warning">
                <KeyRound size={13} aria-hidden="true" />
                First-Login Password Update Required
              </span>
            </div>
            <h1 style={{ fontSize: "1.6rem" }}>Set Your New Account Password</h1>
            <p style={{ marginTop: "6px", marginBottom: "var(--space-4)" }}>
              Hello <strong>{user.full_name}</strong>. For security, you must change your temporary
              password before accessing branch operations.
            </p>

            {error ? (
              <div className="avail-banner avail-banner-error" role="alert" style={{ marginBottom: "var(--space-3)" }}>
                <span>{error}</span>
              </div>
            ) : null}

            <form onSubmit={handleSubmit} className="ops-dashboard-stack" style={{ gap: "var(--space-3)" }}>
              <div className="field-group">
                <label htmlFor="force-pw-current" className="field-label">
                  Current / Temporary Password
                </label>
                <input
                  id="force-pw-current"
                  type="password"
                  className="input"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
              </div>

              <div className="field-group">
                <label htmlFor="force-pw-new" className="field-label">
                  New Password
                </label>
                <input
                  id="force-pw-new"
                  type="password"
                  className="input"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                />
                <span className="field-hint">
                  Use 8-128 characters mixing uppercase, lowercase, numbers, and symbols.
                </span>
              </div>

              <div className="field-group">
                <label htmlFor="force-pw-confirm" className="field-label">
                  Confirm New Password
                </label>
                <input
                  id="force-pw-confirm"
                  type="password"
                  className="input"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                />
              </div>

              <div className="auth-actions-row" style={{ marginTop: "var(--space-2)" }}>
                <Button type="submit" variant="primary" disabled={submitting}>
                  <ShieldCheck size={16} aria-hidden="true" />
                  {submitting ? "Updating Password..." : "Update Password & Continue"}
                </Button>
                <Button type="button" variant="ghost" onClick={() => void logout()}>
                  Sign Out
                </Button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </section>
  );
}
