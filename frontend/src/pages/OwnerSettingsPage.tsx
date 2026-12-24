import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  RefreshCw,
  Save,
  ShieldCheck,
  User as UserIcon,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "../components/common/Button.tsx";
import { ErrorState, LoadingState } from "../components/common/StateFeedback.tsx";
import { useAuth } from "../context/AuthContext.tsx";
import { useAsyncData } from "../hooks/useAsyncData.ts";
import {
  cancelOwnerEmailChange,
  changeOwnerPassword,
  fetchOwnerSettings,
  requestOwnerEmailChange,
  saveOwnerSmtpSettings,
  sendOwnerSmtpTestEmail,
  updateOwnerProfile,
  verifyOwnerEmailChange,
} from "../services/ownerSettingsApi.ts";
import type { AuthUser, OwnerSettingsData } from "../types/api";
import {
  validateOwnerEmailChangeForm,
  validateOwnerPasswordChangeForm,
  validateOwnerProfileForm,
  validateOwnerSmtpForm,
  validateSmtpTestRecipient,
  type OwnerEmailFormErrors,
  type OwnerPasswordFormErrors,
  type OwnerProfileFormErrors,
  type OwnerSmtpFormErrors,
} from "../utils/ownerSettings.ts";

export interface OwnerSettingsViewProps {
  user: AuthUser | null;
  settings: OwnerSettingsData | null;
  loading: boolean;
  error: string | null;
  fullNameInput: string;
  profileErrors: OwnerProfileFormErrors;
  profileFeedback: { type: "success" | "error"; message: string } | null;
  savingProfile: boolean;
  newEmailInput: string;
  emailCurrentPasswordInput: string;
  showEmailPassword: boolean;
  emailErrors: OwnerEmailFormErrors;
  emailFeedback: { type: "success" | "error" | "warning"; message: string } | null;
  submittingEmail: boolean;
  verificationTokenInput: string;
  verifyingEmail: boolean;
  currentPasswordInput: string;
  newPasswordInput: string;
  confirmPasswordInput: string;
  showCurrentPassword: boolean;
  showNewPassword: boolean;
  showConfirmPassword: boolean;
  passwordErrors: OwnerPasswordFormErrors;
  passwordFeedback: { type: "success" | "error"; message: string } | null;
  submittingPassword: boolean;
  passwordConfirmModalOpen: boolean;
  smtpHost?: string;
  smtpPort?: string;
  smtpSecurityMode?: "starttls" | "ssl" | "none";
  smtpFromEmail?: string;
  smtpUsername?: string;
  smtpPassword?: string;
  showSmtpPassword?: boolean;
  smtpClearPassword?: boolean;
  smtpTestRecipientEmail?: string;
  smtpErrors?: OwnerSmtpFormErrors;
  smtpFeedback?: { type: "success" | "error" | "warning"; message: string } | null;
  savingSmtp?: boolean;
  testingSmtp?: boolean;
  onSmtpHostChange?: (value: string) => void;
  onSmtpPortChange?: (value: string) => void;
  onSmtpSecurityModeChange?: (value: "starttls" | "ssl" | "none") => void;
  onSmtpFromEmailChange?: (value: string) => void;
  onSmtpUsernameChange?: (value: string) => void;
  onSmtpPasswordChange?: (value: string) => void;
  onToggleSmtpPassword?: () => void;
  onSmtpClearPasswordChange?: (value: boolean) => void;
  onSmtpTestRecipientChange?: (value: string) => void;
  onSubmitSmtpSettings?: (event: FormEvent<HTMLFormElement>) => void;
  onSendSmtpTestEmail?: () => void;
  onRetry: () => void;
  onFullNameChange: (value: string) => void;
  onSubmitProfile: (event: FormEvent<HTMLFormElement>) => void;
  onNewEmailChange: (value: string) => void;
  onEmailCurrentPasswordChange: (value: string) => void;
  onToggleEmailPassword: () => void;
  onSubmitEmailChange: (event: FormEvent<HTMLFormElement>) => void;
  onVerificationTokenChange: (value: string) => void;
  onSubmitVerifyEmail: (event: FormEvent<HTMLFormElement>) => void;
  onCancelPendingEmail: () => void;
  onCurrentPasswordChange: (value: string) => void;
  onNewPasswordChange: (value: string) => void;
  onConfirmPasswordChange: (value: string) => void;
  onToggleCurrentPassword: () => void;
  onToggleNewPassword: () => void;
  onToggleConfirmPassword: () => void;
  onSubmitPasswordRequest: (event: FormEvent<HTMLFormElement>) => void;
  onConfirmPasswordChangeSubmit: () => void;
  onCancelPasswordConfirm: () => void;
}

export function OwnerSettingsView({
  user,
  settings,
  loading,
  error,
  fullNameInput,
  profileErrors,
  profileFeedback,
  savingProfile,
  newEmailInput,
  emailCurrentPasswordInput,
  showEmailPassword,
  emailErrors,
  emailFeedback,
  submittingEmail,
  verificationTokenInput,
  verifyingEmail,
  currentPasswordInput,
  newPasswordInput,
  confirmPasswordInput,
  showCurrentPassword,
  showNewPassword,
  showConfirmPassword,
  passwordErrors,
  passwordFeedback,
  submittingPassword,
  passwordConfirmModalOpen,
  smtpHost = "",
  smtpPort = "587",
  smtpSecurityMode = "starttls",
  smtpFromEmail = "",
  smtpUsername = "",
  smtpPassword = "",
  showSmtpPassword = false,
  smtpClearPassword = false,
  smtpTestRecipientEmail = "",
  smtpErrors = {},
  smtpFeedback = null,
  savingSmtp = false,
  testingSmtp = false,
  onSmtpHostChange,
  onSmtpPortChange,
  onSmtpSecurityModeChange,
  onSmtpFromEmailChange,
  onSmtpUsernameChange,
  onSmtpPasswordChange,
  onToggleSmtpPassword,
  onSmtpClearPasswordChange,
  onSmtpTestRecipientChange,
  onSubmitSmtpSettings,
  onSendSmtpTestEmail,
  onRetry,
  onFullNameChange,
  onSubmitProfile,
  onNewEmailChange,
  onEmailCurrentPasswordChange,
  onToggleEmailPassword,
  onSubmitEmailChange,
  onVerificationTokenChange,
  onSubmitVerifyEmail,
  onCancelPendingEmail,
  onCurrentPasswordChange,
  onNewPasswordChange,
  onConfirmPasswordChange,
  onToggleCurrentPassword,
  onToggleNewPassword,
  onToggleConfirmPassword,
  onSubmitPasswordRequest,
  onConfirmPasswordChangeSubmit,
  onCancelPasswordConfirm,
}: OwnerSettingsViewProps) {
  const activeUser = settings?.user ?? user;
  const emailProviderConfigured = settings?.email_delivery_configured ?? false;

  return (
    <section className="section">
      <div className="container">
        <div className="section-header-row">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <span className="eyebrow">Executive Security</span>
            <h1>Owner Account Settings</h1>
            <p style={{ maxWidth: "66ch" }}>
              Manage your Owner display name, verified login email address, and account password.
              Sensitive credential updates enforce password confirmation and server-side checks.
            </p>
          </div>

          <div className="inventory-header-actions">
            <Button variant="secondary" onClick={onRetry} disabled={loading}>
              <RefreshCw size={16} aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </div>

        <div className="branch-context-banner" role="region" aria-label="Owner account summary">
          <div className="branch-context-meta">
            <ShieldCheck size={17} aria-hidden="true" />
            <span>
              Signed in as <strong>{activeUser?.full_name ?? "Owner"}</strong> (
              <span className="ops-cell-mono">{activeUser?.email ?? "—"}</span>) &middot; Role:{" "}
              <strong>Owner</strong>
            </span>
          </div>
          <span className="badge badge-gold">Owner Exclusive</span>
        </div>

        {loading && !settings ? (
          <div className="ops-section-card">
            <LoadingState label="Loading Owner account settings..." />
          </div>
        ) : null}

        {!loading && error && !settings ? (
          <div className="ops-section-card">
            <ErrorState
              title="Unable to load Owner account settings"
              message={error}
              onRetry={onRetry}
            />
          </div>
        ) : null}

        {settings || !loading ? (
          <div className="ops-dashboard-stack">
            {/* Section 1: Owner Full Name */}
            <section className="ops-section-card" aria-labelledby="owner-profile-heading">
              <div className="ops-section-header">
                <div className="ops-section-title-group">
                  <span className="eyebrow">Profile Identity</span>
                  <h2 id="owner-profile-heading" style={{ fontSize: "1.25rem" }}>
                    Owner Full Name
                  </h2>
                  <p className="ops-status-note">
                    Your display name is reflected across the Owner navigation and executive consoles.
                  </p>
                </div>
                <UserIcon size={20} aria-hidden="true" />
              </div>

              {profileFeedback ? (
                <div
                  className={`avail-banner ${
                    profileFeedback.type === "success"
                      ? "avail-banner-success"
                      : "avail-banner-error"
                  }`}
                  role={profileFeedback.type === "error" ? "alert" : "status"}
                >
                  {profileFeedback.message}
                </div>
              ) : null}

              <form onSubmit={onSubmitProfile} className="avail-form" noValidate>
                <div className="form-grid-2">
                  <div className="field-group">
                    <label htmlFor="owner-settings-full-name" className="field-label">
                      Owner Full Name
                    </label>
                    <input
                      id="owner-settings-full-name"
                      type="text"
                      className={profileErrors.fullName ? "input input-invalid" : "input"}
                      placeholder="Srikanth"
                      value={fullNameInput}
                      onChange={(e) => onFullNameChange(e.target.value)}
                      disabled={savingProfile}
                      aria-invalid={Boolean(profileErrors.fullName)}
                      required
                    />
                    {profileErrors.fullName ? (
                      <span className="field-error" role="alert">
                        {profileErrors.fullName}
                      </span>
                    ) : null}
                  </div>

                  <div className="field-group">
                    <label htmlFor="owner-settings-role-readonly" className="field-label">
                      Account Role &amp; Scope
                    </label>
                    <input
                      id="owner-settings-role-readonly"
                      type="text"
                      className="input input-readonly"
                      value="Owner (All Branches)"
                      readOnly
                    />
                  </div>
                </div>

                <div className="auth-actions-row">
                  <Button type="submit" variant="primary" disabled={savingProfile}>
                    <Save size={15} aria-hidden="true" />
                    {savingProfile ? "Saving Name..." : "Save Display Name"}
                  </Button>
                </div>
              </form>
            </section>

            {/* Section 2: Login Email Address (Verified Change) */}
            <section className="ops-section-card" aria-labelledby="owner-email-heading">
              <div className="ops-section-header">
                <div className="ops-section-title-group">
                  <span className="eyebrow">Login Identity</span>
                  <h2 id="owner-email-heading" style={{ fontSize: "1.25rem" }}>
                    Login Email Address
                  </h2>
                  <p className="ops-status-note">
                    Changing your login email requires current-password confirmation and ownership
                    verification of the new address before it takes effect.
                  </p>
                </div>
                <Mail size={20} aria-hidden="true" />
              </div>

              {!emailProviderConfigured ? (
                <div className="avail-banner avail-banner-warning" role="status">
                  <div className="avail-banner-title">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>Email delivery provider is not configured</span>
                  </div>
                  <span>
                    Configure SMTP settings below under{" "}
                    <a href="#owner-smtp-heading" className="inline-link-btn">
                      SMTP Server Configuration &amp; Verification
                    </a>{" "}
                    (or via backend environment variables) to enable login email verification.
                    Unverified email changes are blocked and your current login email (
                    <strong>{activeUser?.email}</strong>) remains active.
                  </span>
                </div>
              ) : null}

              {emailFeedback ? (
                <div
                  className={`avail-banner ${
                    emailFeedback.type === "success"
                      ? "avail-banner-success"
                      : emailFeedback.type === "warning"
                        ? "avail-banner-warning"
                        : "avail-banner-error"
                  }`}
                  role={emailFeedback.type === "error" ? "alert" : "status"}
                >
                  {emailFeedback.message}
                </div>
              ) : null}

              <form onSubmit={onSubmitEmailChange} className="avail-form" noValidate>
                <div className="form-grid-2">
                  <div className="field-group">
                    <label htmlFor="owner-settings-current-email" className="field-label">
                      Active Login Email
                    </label>
                    <input
                      id="owner-settings-current-email"
                      type="email"
                      className="input input-readonly"
                      value={activeUser?.email ?? ""}
                      readOnly
                    />
                  </div>

                  <div className="field-group">
                    <label htmlFor="owner-settings-new-email" className="field-label">
                      New Login Email
                    </label>
                    <input
                      id="owner-settings-new-email"
                      type="email"
                      autoComplete="email"
                      className={emailErrors.newEmail ? "input input-invalid" : "input"}
                      placeholder="new-owner@hotelhgrand.in"
                      value={newEmailInput}
                      onChange={(e) => onNewEmailChange(e.target.value)}
                      disabled={submittingEmail}
                      aria-invalid={Boolean(emailErrors.newEmail)}
                      required
                    />
                    {emailErrors.newEmail ? (
                      <span className="field-error" role="alert">
                        {emailErrors.newEmail}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="field-group">
                  <label htmlFor="owner-settings-email-password" className="field-label">
                    Current Password (Required to Authorize Email Change)
                  </label>
                  <div className="search-input-wrap">
                    <input
                      id="owner-settings-email-password"
                      type={showEmailPassword ? "text" : "password"}
                      autoComplete="current-password"
                      className={emailErrors.currentPassword ? "input input-invalid" : "input"}
                      style={{ paddingRight: "44px" }}
                      value={emailCurrentPasswordInput}
                      onChange={(e) => onEmailCurrentPasswordChange(e.target.value)}
                      disabled={submittingEmail}
                      aria-invalid={Boolean(emailErrors.currentPassword)}
                      required
                    />
                    <button
                      type="button"
                      className="search-clear-btn"
                      onClick={onToggleEmailPassword}
                      aria-label={showEmailPassword ? "Hide password" : "Show password"}
                    >
                      {showEmailPassword ? (
                        <EyeOff size={16} aria-hidden="true" />
                      ) : (
                        <Eye size={16} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {emailErrors.currentPassword ? (
                    <span className="field-error" role="alert">
                      {emailErrors.currentPassword}
                    </span>
                  ) : null}
                </div>

                <div className="auth-actions-row">
                  <Button type="submit" variant="secondary" disabled={submittingEmail}>
                    <Mail size={15} aria-hidden="true" />
                    {submittingEmail ? "Sending Verification..." : "Request Email Change"}
                  </Button>
                </div>
              </form>

              {settings?.pending_email ? (
                <div className="exp-receipt-box" style={{ flexDirection: "column", alignItems: "stretch" }}>
                  <div className="override-card-top">
                    <span>
                      Pending verification for{" "}
                      <strong className="ops-cell-mono">{settings.pending_email}</strong>. Your
                      login email remains <strong>{activeUser?.email}</strong> until verified.
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={onCancelPendingEmail}
                      disabled={verifyingEmail}
                    >
                      Cancel Request
                    </Button>
                  </div>

                  <form onSubmit={onSubmitVerifyEmail} className="ops-search-row" noValidate>
                    <input
                      id="owner-settings-verify-token"
                      type="text"
                      className="input"
                      placeholder="Paste emailed verification token..."
                      value={verificationTokenInput}
                      onChange={(e) => onVerificationTokenChange(e.target.value)}
                      disabled={verifyingEmail}
                    />
                    <Button type="submit" variant="primary" disabled={verifyingEmail}>
                      <CheckCircle2 size={15} aria-hidden="true" />
                      {verifyingEmail ? "Verifying..." : "Verify & Activate Email"}
                    </Button>
                  </form>
                </div>
              ) : null}
            </section>

            {/* Section 3: Change Password */}
            <section className="ops-section-card" aria-labelledby="owner-password-heading">
              <div className="ops-section-header">
                <div className="ops-section-title-group">
                  <span className="eyebrow">Credential Rotation</span>
                  <h2 id="owner-password-heading" style={{ fontSize: "1.25rem" }}>
                    Change Password
                  </h2>
                  <p className="ops-status-note">
                    Updating your password immediately revokes all active Owner access and refresh
                    tokens and requires signing in again.
                  </p>
                </div>
                <KeyRound size={20} aria-hidden="true" />
              </div>

              {passwordFeedback ? (
                <div
                  className={`avail-banner ${
                    passwordFeedback.type === "success"
                      ? "avail-banner-success"
                      : "avail-banner-error"
                  }`}
                  role={passwordFeedback.type === "error" ? "alert" : "status"}
                >
                  {passwordFeedback.message}
                </div>
              ) : null}

              <form onSubmit={onSubmitPasswordRequest} className="avail-form" noValidate>
                <div className="field-group">
                  <label htmlFor="owner-settings-current-password" className="field-label">
                    Current Password
                  </label>
                  <div className="search-input-wrap">
                    <input
                      id="owner-settings-current-password"
                      type={showCurrentPassword ? "text" : "password"}
                      autoComplete="current-password"
                      className={passwordErrors.currentPassword ? "input input-invalid" : "input"}
                      style={{ paddingRight: "44px" }}
                      value={currentPasswordInput}
                      onChange={(e) => onCurrentPasswordChange(e.target.value)}
                      disabled={submittingPassword}
                      aria-invalid={Boolean(passwordErrors.currentPassword)}
                      required
                    />
                    <button
                      type="button"
                      className="search-clear-btn"
                      onClick={onToggleCurrentPassword}
                      aria-label={showCurrentPassword ? "Hide current password" : "Show current password"}
                    >
                      {showCurrentPassword ? (
                        <EyeOff size={16} aria-hidden="true" />
                      ) : (
                        <Eye size={16} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {passwordErrors.currentPassword ? (
                    <span className="field-error" role="alert">
                      {passwordErrors.currentPassword}
                    </span>
                  ) : null}
                </div>

                <div className="form-grid-2">
                  <div className="field-group">
                    <label htmlFor="owner-settings-new-password" className="field-label">
                      New Password
                    </label>
                    <div className="search-input-wrap">
                      <input
                        id="owner-settings-new-password"
                        type={showNewPassword ? "text" : "password"}
                        autoComplete="new-password"
                        className={passwordErrors.newPassword ? "input input-invalid" : "input"}
                        style={{ paddingRight: "44px" }}
                        placeholder="8–128 characters"
                        value={newPasswordInput}
                        onChange={(e) => onNewPasswordChange(e.target.value)}
                        disabled={submittingPassword}
                        aria-invalid={Boolean(passwordErrors.newPassword)}
                        required
                      />
                      <button
                        type="button"
                        className="search-clear-btn"
                        onClick={onToggleNewPassword}
                        aria-label={showNewPassword ? "Hide new password" : "Show new password"}
                      >
                        {showNewPassword ? (
                          <EyeOff size={16} aria-hidden="true" />
                        ) : (
                          <Eye size={16} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {passwordErrors.newPassword ? (
                      <span className="field-error" role="alert">
                        {passwordErrors.newPassword}
                      </span>
                    ) : null}
                  </div>

                  <div className="field-group">
                    <label htmlFor="owner-settings-confirm-password" className="field-label">
                      Confirm New Password
                    </label>
                    <div className="search-input-wrap">
                      <input
                        id="owner-settings-confirm-password"
                        type={showConfirmPassword ? "text" : "password"}
                        autoComplete="new-password"
                        className={passwordErrors.confirmPassword ? "input input-invalid" : "input"}
                        style={{ paddingRight: "44px" }}
                        placeholder="Re-enter new password"
                        value={confirmPasswordInput}
                        onChange={(e) => onConfirmPasswordChange(e.target.value)}
                        disabled={submittingPassword}
                        aria-invalid={Boolean(passwordErrors.confirmPassword)}
                        required
                      />
                      <button
                        type="button"
                        className="search-clear-btn"
                        onClick={onToggleConfirmPassword}
                        aria-label={
                          showConfirmPassword ? "Hide confirm password" : "Show confirm password"
                        }
                      >
                        {showConfirmPassword ? (
                          <EyeOff size={16} aria-hidden="true" />
                        ) : (
                          <Eye size={16} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {passwordErrors.confirmPassword ? (
                      <span className="field-error" role="alert">
                        {passwordErrors.confirmPassword}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="auth-actions-row">
                  <Button type="submit" variant="primary" disabled={submittingPassword}>
                    <KeyRound size={15} aria-hidden="true" />
                    {submittingPassword ? "Updating Password..." : "Update Password"}
                  </Button>
                </div>
              </form>
            </section>

            {/* Section 4: Outgoing Email / SMTP Server Configuration */}
            <section className="ops-section-card" aria-labelledby="owner-smtp-heading">
              <div className="ops-section-header">
                <div className="ops-section-title-group">
                  <span className="eyebrow">Outgoing Email Delivery</span>
                  <h2 id="owner-smtp-heading" style={{ fontSize: "1.25rem" }}>
                    SMTP Server Configuration &amp; Verification
                  </h2>
                  <p className="ops-status-note">
                    Configure SMTP credentials used for verified Owner login email updates and
                    alerts. Stored SMTP passwords are never displayed or returned by the API.
                  </p>
                </div>
                <span
                  className={`badge ${emailProviderConfigured ? "badge-success" : "badge-warning"}`}
                >
                  {emailProviderConfigured ? "SMTP Active" : "Not Configured"}
                </span>
              </div>

              {smtpFeedback ? (
                <div
                  className={`avail-banner ${
                    smtpFeedback.type === "success"
                      ? "avail-banner-success"
                      : smtpFeedback.type === "warning"
                        ? "avail-banner-warning"
                        : "avail-banner-error"
                  }`}
                  role={smtpFeedback.type === "error" ? "alert" : "status"}
                >
                  {smtpFeedback.message}
                </div>
              ) : null}

              <form
                onSubmit={onSubmitSmtpSettings ?? ((e) => e.preventDefault())}
                className="avail-form"
                noValidate
              >
                <div className="form-grid-2">
                  <div className="field-group">
                    <label htmlFor="owner-smtp-host" className="field-label">
                      SMTP Host
                    </label>
                    <input
                      id="owner-smtp-host"
                      type="text"
                      className={smtpErrors.host ? "input input-invalid" : "input"}
                      placeholder="smtp.gmail.com or smtp.sendgrid.net"
                      value={smtpHost}
                      onChange={(e) => onSmtpHostChange?.(e.target.value)}
                      disabled={savingSmtp || testingSmtp}
                      aria-invalid={Boolean(smtpErrors.host)}
                    />
                    {smtpErrors.host ? (
                      <span className="field-error" role="alert">
                        {smtpErrors.host}
                      </span>
                    ) : null}
                  </div>

                  <div className="field-group">
                    <label htmlFor="owner-smtp-port" className="field-label">
                      SMTP Port
                    </label>
                    <input
                      id="owner-smtp-port"
                      type="number"
                      min={1}
                      max={65535}
                      className={smtpErrors.port ? "input input-invalid" : "input"}
                      placeholder="587"
                      value={smtpPort}
                      onChange={(e) => onSmtpPortChange?.(e.target.value)}
                      disabled={savingSmtp || testingSmtp}
                      aria-invalid={Boolean(smtpErrors.port)}
                    />
                    {smtpErrors.port ? (
                      <span className="field-error" role="alert">
                        {smtpErrors.port}
                      </span>
                    ) : null}
                  </div>

                  <div className="field-group">
                    <label htmlFor="owner-smtp-security" className="field-label">
                      Transport Security
                    </label>
                    <select
                      id="owner-smtp-security"
                      className="select"
                      value={smtpSecurityMode}
                      onChange={(e) =>
                        onSmtpSecurityModeChange?.(
                          e.target.value as "starttls" | "ssl" | "none"
                        )
                      }
                      disabled={savingSmtp || testingSmtp}
                    >
                      <option value="starttls">STARTTLS (Recommended · Port 587)</option>
                      <option value="ssl">Implicit SSL/TLS (Port 465)</option>
                      <option value="none">Plain / Internal Relay (No TLS)</option>
                    </select>
                  </div>

                  <div className="field-group">
                    <label htmlFor="owner-smtp-from" className="field-label">
                      Sender &ldquo;From&rdquo; Email
                    </label>
                    <input
                      id="owner-smtp-from"
                      type="email"
                      className={smtpErrors.fromEmail ? "input input-invalid" : "input"}
                      placeholder="reservations@hotelhgrand.in"
                      value={smtpFromEmail}
                      onChange={(e) => onSmtpFromEmailChange?.(e.target.value)}
                      disabled={savingSmtp || testingSmtp}
                      aria-invalid={Boolean(smtpErrors.fromEmail)}
                    />
                    {smtpErrors.fromEmail ? (
                      <span className="field-error" role="alert">
                        {smtpErrors.fromEmail}
                      </span>
                    ) : null}
                  </div>

                  <div className="field-group">
                    <label htmlFor="owner-smtp-username" className="field-label">
                      SMTP Username (Optional)
                    </label>
                    <input
                      id="owner-smtp-username"
                      type="text"
                      autoComplete="off"
                      className="input"
                      placeholder="SMTP login username or API key ID"
                      value={smtpUsername}
                      onChange={(e) => onSmtpUsernameChange?.(e.target.value)}
                      disabled={savingSmtp || testingSmtp}
                    />
                  </div>

                  <div className="field-group">
                    <label htmlFor="owner-smtp-password" className="field-label">
                      SMTP Password / App Password
                      {settings?.smtp?.password_configured ? " (Saved)" : ""}
                    </label>
                    <div className="search-input-wrap">
                      <input
                        id="owner-smtp-password"
                        type={showSmtpPassword ? "text" : "password"}
                        autoComplete="new-password"
                        className="input"
                        style={{ paddingRight: "44px" }}
                        placeholder={
                          settings?.smtp?.password_configured
                            ? "•••••••••••• (leave blank to keep saved)"
                            : "Enter SMTP password or app key"
                        }
                        value={smtpPassword}
                        onChange={(e) => onSmtpPasswordChange?.(e.target.value)}
                        disabled={savingSmtp || testingSmtp || smtpClearPassword}
                      />
                      <button
                        type="button"
                        className="search-clear-btn"
                        onClick={onToggleSmtpPassword}
                        aria-label={
                          showSmtpPassword ? "Hide SMTP password" : "Show SMTP password"
                        }
                      >
                        {showSmtpPassword ? (
                          <EyeOff size={16} aria-hidden="true" />
                        ) : (
                          <Eye size={16} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {settings?.smtp?.password_configured ? (
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "8px",
                          marginTop: "6px",
                          fontSize: "0.85rem",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={smtpClearPassword}
                          onChange={(e) => onSmtpClearPasswordChange?.(e.target.checked)}
                          disabled={savingSmtp || testingSmtp}
                        />
                        Remove saved SMTP password
                      </label>
                    ) : null}
                  </div>
                </div>

                <div className="auth-actions-row">
                  <Button type="submit" variant="primary" disabled={savingSmtp || testingSmtp}>
                    <Save size={15} aria-hidden="true" />
                    {savingSmtp ? "Saving SMTP..." : "Save SMTP Settings"}
                  </Button>
                </div>
              </form>

              <div
                className="exp-receipt-box"
                style={{ flexDirection: "column", alignItems: "stretch", marginTop: "12px" }}
              >
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="owner-smtp-test-recipient" className="field-label">
                    Send Verification Test Email
                  </label>
                  <div className="ops-search-row">
                    <input
                      id="owner-smtp-test-recipient"
                      type="email"
                      className={smtpErrors.testRecipientEmail ? "input input-invalid" : "input"}
                      placeholder="owner@hotelhgrand.in"
                      value={smtpTestRecipientEmail}
                      onChange={(e) => onSmtpTestRecipientChange?.(e.target.value)}
                      disabled={testingSmtp || savingSmtp}
                      aria-invalid={Boolean(smtpErrors.testRecipientEmail)}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => onSendSmtpTestEmail?.()}
                      disabled={testingSmtp || savingSmtp || !emailProviderConfigured}
                    >
                      <Mail size={15} aria-hidden="true" />
                      {testingSmtp ? "Sending Test..." : "Send Test Email"}
                    </Button>
                  </div>
                  {smtpErrors.testRecipientEmail ? (
                    <span className="field-error" role="alert">
                      {smtpErrors.testRecipientEmail}
                    </span>
                  ) : null}
                </div>
              </div>
            </section>
          </div>
        ) : null}
      </div>

      {passwordConfirmModalOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submittingPassword) {
              onCancelPasswordConfirm();
            }
          }}
        >
          <div
            className="modal-dialog modal-dialog-md"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="owner-password-confirm-title"
            aria-describedby="owner-password-confirm-desc"
          >
            <div className="modal-header">
              <div>
                <span className="eyebrow">Confirm Credential Change</span>
                <h2
                  id="owner-password-confirm-title"
                  style={{ fontSize: "1.35rem", marginTop: "4px" }}
                >
                  Update Owner Password?
                </h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={onCancelPasswordConfirm}
                disabled={submittingPassword}
                aria-label="Close confirmation dialog"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              <div className="avail-banner avail-banner-warning" id="owner-password-confirm-desc">
                <div className="avail-banner-title">
                  <AlertTriangle size={17} aria-hidden="true" />
                  <span>All active sessions will be signed out</span>
                </div>
                <span>
                  Changing your Owner password immediately invalidates all existing access and
                  refresh tokens across every session. You will be redirected to sign in again with
                  your new password.
                </span>
              </div>

              <div className="modal-footer">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={onCancelPasswordConfirm}
                  disabled={submittingPassword}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={onConfirmPasswordChangeSubmit}
                  disabled={submittingPassword}
                >
                  <KeyRound size={15} aria-hidden="true" />
                  {submittingPassword ? "Updating..." : "Confirm Password Change"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function OwnerSettingsPage() {
  const { user, updateUser, clearSession } = useAuth();
  const navigate = useNavigate();

  const settingsState = useAsyncData((signal) => fetchOwnerSettings(signal), []);
  const [localSettings, setLocalSettings] = useState<OwnerSettingsData | null>(null);
  const resolvedSettings = localSettings ?? settingsState.data;

  const [fullNameInput, setFullNameInput] = useState(user?.full_name ?? "");
  const [profileErrors, setProfileErrors] = useState<OwnerProfileFormErrors>({});
  const [profileFeedback, setProfileFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [newEmailInput, setNewEmailInput] = useState("");
  const [emailCurrentPasswordInput, setEmailCurrentPasswordInput] = useState("");
  const [showEmailPassword, setShowEmailPassword] = useState(false);
  const [emailErrors, setEmailErrors] = useState<OwnerEmailFormErrors>({});
  const [emailFeedback, setEmailFeedback] = useState<{
    type: "success" | "error" | "warning";
    message: string;
  } | null>(null);
  const [submittingEmail, setSubmittingEmail] = useState(false);
  const [verificationTokenInput, setVerificationTokenInput] = useState("");
  const [verifyingEmail, setVerifyingEmail] = useState(false);

  const [currentPasswordInput, setCurrentPasswordInput] = useState("");
  const [newPasswordInput, setNewPasswordInput] = useState("");
  const [confirmPasswordInput, setConfirmPasswordInput] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordErrors, setPasswordErrors] = useState<OwnerPasswordFormErrors>({});
  const [passwordFeedback, setPasswordFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [submittingPassword, setSubmittingPassword] = useState(false);
  const [passwordConfirmModalOpen, setPasswordConfirmModalOpen] = useState(false);

  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpSecurityMode, setSmtpSecurityMode] = useState<"starttls" | "ssl" | "none">("starttls");
  const [smtpFromEmail, setSmtpFromEmail] = useState("");
  const [smtpUsername, setSmtpUsername] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [showSmtpPassword, setShowSmtpPassword] = useState(false);
  const [smtpClearPassword, setSmtpClearPassword] = useState(false);
  const [smtpTestRecipientEmail, setSmtpTestRecipientEmail] = useState(user?.email ?? "");
  const [smtpErrors, setSmtpErrors] = useState<OwnerSmtpFormErrors>({});
  const [smtpFeedback, setSmtpFeedback] = useState<{
    type: "success" | "error" | "warning";
    message: string;
  } | null>(null);
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [testingSmtp, setTestingSmtp] = useState(false);

  useEffect(() => {
    if (settingsState.data) {
      setLocalSettings(settingsState.data);
      setFullNameInput(settingsState.data.user.full_name);
      if (settingsState.data.smtp) {
        setSmtpHost(settingsState.data.smtp.host ?? "");
        setSmtpPort(String(settingsState.data.smtp.port || 587));
        setSmtpSecurityMode(settingsState.data.smtp.security_mode ?? "starttls");
        setSmtpFromEmail(settingsState.data.smtp.from_email ?? "");
        setSmtpUsername(settingsState.data.smtp.username ?? "");
      }
      if (settingsState.data.user.email && !smtpTestRecipientEmail) {
        setSmtpTestRecipientEmail(settingsState.data.user.email);
      }
    }
  }, [settingsState.data]);

  const handleSubmitProfile = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setProfileFeedback(null);
      const currentName = resolvedSettings?.user.full_name ?? user?.full_name;
      const check = validateOwnerProfileForm(fullNameInput, currentName);
      if (!check.ok) {
        setProfileErrors(check.errors);
        if (check.formError) {
          setProfileFeedback({ type: "error", message: check.formError });
        }
        return;
      }

      setProfileErrors({});
      setSavingProfile(true);
      try {
        const res = await updateOwnerProfile({ full_name: check.fullName });
        setLocalSettings(res.settings);
        setFullNameInput(res.settings.user.full_name);
        updateUser?.(res.settings.user);
        setProfileFeedback({
          type: "success",
          message: res.message || "Owner display name updated successfully.",
        });
      } catch (err) {
        setProfileFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Unable to update display name.",
        });
      } finally {
        setSavingProfile(false);
      }
    },
    [fullNameInput, resolvedSettings, user?.full_name, updateUser]
  );

  const handleSubmitEmailChange = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setEmailFeedback(null);
      const activeEmail = resolvedSettings?.user.email ?? user?.email;
      const check = validateOwnerEmailChangeForm(
        newEmailInput,
        emailCurrentPasswordInput,
        activeEmail
      );
      if (!check.ok) {
        setEmailErrors(check.errors);
        return;
      }

      setEmailErrors({});
      setSubmittingEmail(true);
      try {
        const res = await requestOwnerEmailChange({
          new_email: check.newEmail,
          current_password: check.currentPassword,
        });
        setLocalSettings(res.settings);
        setEmailCurrentPasswordInput("");
        setEmailFeedback({
          type: "success",
          message: res.message || "Verification email sent.",
        });
      } catch (err) {
        setEmailFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Unable to initiate email change.",
        });
      } finally {
        setSubmittingEmail(false);
      }
    },
    [newEmailInput, emailCurrentPasswordInput, resolvedSettings, user?.email]
  );

  const handleSubmitVerifyEmail = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setEmailFeedback(null);
      if (!verificationTokenInput.trim()) {
        setEmailFeedback({
          type: "error",
          message: "Enter the verification token sent to your new email address.",
        });
        return;
      }
      setVerifyingEmail(true);
      try {
        const res = await verifyOwnerEmailChange({ token: verificationTokenInput.trim() });
        setLocalSettings(res.settings);
        setNewEmailInput("");
        setVerificationTokenInput("");
        updateUser?.(res.settings.user);
        setEmailFeedback({
          type: "success",
          message: res.message || "Login email verified and activated.",
        });
      } catch (err) {
        setEmailFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Unable to verify email token.",
        });
      } finally {
        setVerifyingEmail(false);
      }
    },
    [verificationTokenInput, updateUser]
  );

  const handleCancelPendingEmail = useCallback(async () => {
    setEmailFeedback(null);
    setVerifyingEmail(true);
    try {
      const res = await cancelOwnerEmailChange();
      setLocalSettings(res.settings);
      setVerificationTokenInput("");
      setEmailFeedback({
        type: "warning",
        message: res.message || "Pending email change cancelled.",
      });
    } catch (err) {
      setEmailFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Unable to cancel pending email change.",
      });
    } finally {
      setVerifyingEmail(false);
    }
  }, []);

  const handleSubmitPasswordRequest = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setPasswordFeedback(null);
      const check = validateOwnerPasswordChangeForm(
        currentPasswordInput,
        newPasswordInput,
        confirmPasswordInput
      );
      if (!check.ok) {
        setPasswordErrors(check.errors);
        return;
      }
      setPasswordErrors({});
      setPasswordConfirmModalOpen(true);
    },
    [currentPasswordInput, newPasswordInput, confirmPasswordInput]
  );

  const handleConfirmPasswordChange = useCallback(async () => {
    setPasswordFeedback(null);
    setSubmittingPassword(true);
    try {
      await changeOwnerPassword({
        current_password: currentPasswordInput,
        new_password: newPasswordInput,
        confirm_password: confirmPasswordInput,
      });
      setPasswordConfirmModalOpen(false);
      clearSession?.();
      navigate("/owner/login", { replace: true });
    } catch (err) {
      setPasswordConfirmModalOpen(false);
      setPasswordFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Unable to change Owner password.",
      });
    } finally {
      setSubmittingPassword(false);
    }
  }, [currentPasswordInput, newPasswordInput, confirmPasswordInput, clearSession, navigate]);

  const handleSubmitSmtpSettings = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setSmtpFeedback(null);
      const check = validateOwnerSmtpForm({
        host: smtpHost,
        port: smtpPort,
        securityMode: smtpSecurityMode,
        fromEmail: smtpFromEmail,
        username: smtpUsername,
        password: smtpPassword,
        clearPassword: smtpClearPassword,
      });
      if (!check.ok) {
        setSmtpErrors(check.errors);
        return;
      }

      setSmtpErrors({});
      setSavingSmtp(true);
      try {
        const res = await saveOwnerSmtpSettings(check.payload);
        setLocalSettings(res.settings);
        setSmtpPassword("");
        setSmtpClearPassword(false);
        setSmtpFeedback({
          type: "success",
          message: res.message || "SMTP settings saved and reloaded cleanly.",
        });
      } catch (err) {
        setSmtpFeedback({
          type: "error",
          message: err instanceof Error ? err.message : "Unable to save SMTP settings.",
        });
      } finally {
        setSavingSmtp(false);
      }
    },
    [smtpHost, smtpPort, smtpSecurityMode, smtpFromEmail, smtpUsername, smtpPassword, smtpClearPassword]
  );

  const handleSendSmtpTestEmail = useCallback(async () => {
    setSmtpFeedback(null);
    const check = validateSmtpTestRecipient(smtpTestRecipientEmail);
    if (!check.ok) {
      setSmtpErrors((prev) => ({ ...prev, testRecipientEmail: check.error }));
      return;
    }
    setSmtpErrors((prev) => ({ ...prev, testRecipientEmail: undefined }));
    setTestingSmtp(true);
    try {
      const res = await sendOwnerSmtpTestEmail(check.recipientEmail);
      setSmtpFeedback({
        type: "success",
        message: res.message || `Verification test email sent to ${res.result.recipient_email}.`,
      });
    } catch (err) {
      setSmtpFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to send SMTP test email.",
      });
    } finally {
      setTestingSmtp(false);
    }
  }, [smtpTestRecipientEmail]);

  return (
    <OwnerSettingsView
      user={user}
      settings={resolvedSettings}
      loading={settingsState.loading}
      error={settingsState.error}
      fullNameInput={fullNameInput}
      profileErrors={profileErrors}
      profileFeedback={profileFeedback}
      savingProfile={savingProfile}
      newEmailInput={newEmailInput}
      emailCurrentPasswordInput={emailCurrentPasswordInput}
      showEmailPassword={showEmailPassword}
      emailErrors={emailErrors}
      emailFeedback={emailFeedback}
      submittingEmail={submittingEmail}
      verificationTokenInput={verificationTokenInput}
      verifyingEmail={verifyingEmail}
      currentPasswordInput={currentPasswordInput}
      newPasswordInput={newPasswordInput}
      confirmPasswordInput={confirmPasswordInput}
      showCurrentPassword={showCurrentPassword}
      showNewPassword={showNewPassword}
      showConfirmPassword={showConfirmPassword}
      passwordErrors={passwordErrors}
      passwordFeedback={passwordFeedback}
      submittingPassword={submittingPassword}
      passwordConfirmModalOpen={passwordConfirmModalOpen}
      smtpHost={smtpHost}
      smtpPort={smtpPort}
      smtpSecurityMode={smtpSecurityMode}
      smtpFromEmail={smtpFromEmail}
      smtpUsername={smtpUsername}
      smtpPassword={smtpPassword}
      showSmtpPassword={showSmtpPassword}
      smtpClearPassword={smtpClearPassword}
      smtpTestRecipientEmail={smtpTestRecipientEmail}
      smtpErrors={smtpErrors}
      smtpFeedback={smtpFeedback}
      savingSmtp={savingSmtp}
      testingSmtp={testingSmtp}
      onSmtpHostChange={(val) => {
        setSmtpHost(val);
        setSmtpErrors((prev) => ({ ...prev, host: undefined }));
        setSmtpFeedback(null);
      }}
      onSmtpPortChange={(val) => {
        setSmtpPort(val);
        setSmtpErrors((prev) => ({ ...prev, port: undefined }));
        setSmtpFeedback(null);
      }}
      onSmtpSecurityModeChange={(val) => {
        setSmtpSecurityMode(val);
        if (val === "ssl" && smtpPort === "587") setSmtpPort("465");
        if (val === "starttls" && smtpPort === "465") setSmtpPort("587");
        setSmtpFeedback(null);
      }}
      onSmtpFromEmailChange={(val) => {
        setSmtpFromEmail(val);
        setSmtpErrors((prev) => ({ ...prev, fromEmail: undefined }));
        setSmtpFeedback(null);
      }}
      onSmtpUsernameChange={(val) => {
        setSmtpUsername(val);
        setSmtpFeedback(null);
      }}
      onSmtpPasswordChange={(val) => {
        setSmtpPassword(val);
        setSmtpFeedback(null);
      }}
      onToggleSmtpPassword={() => setShowSmtpPassword((prev) => !prev)}
      onSmtpClearPasswordChange={(val) => {
        setSmtpClearPassword(val);
        if (val) setSmtpPassword("");
        setSmtpFeedback(null);
      }}
      onSmtpTestRecipientChange={(val) => {
        setSmtpTestRecipientEmail(val);
        setSmtpErrors((prev) => ({ ...prev, testRecipientEmail: undefined }));
        setSmtpFeedback(null);
      }}
      onSubmitSmtpSettings={handleSubmitSmtpSettings}
      onSendSmtpTestEmail={handleSendSmtpTestEmail}
      onRetry={() => settingsState.reload()}
      onFullNameChange={(val) => {
        setFullNameInput(val);
        setProfileErrors({});
        setProfileFeedback(null);
      }}
      onSubmitProfile={handleSubmitProfile}
      onNewEmailChange={(val) => {
        setNewEmailInput(val);
        setEmailErrors((prev) => ({ ...prev, newEmail: undefined }));
        setEmailFeedback(null);
      }}
      onEmailCurrentPasswordChange={(val) => {
        setEmailCurrentPasswordInput(val);
        setEmailErrors((prev) => ({ ...prev, currentPassword: undefined }));
        setEmailFeedback(null);
      }}
      onToggleEmailPassword={() => setShowEmailPassword((prev) => !prev)}
      onSubmitEmailChange={handleSubmitEmailChange}
      onVerificationTokenChange={(val) => setVerificationTokenInput(val)}
      onSubmitVerifyEmail={handleSubmitVerifyEmail}
      onCancelPendingEmail={handleCancelPendingEmail}
      onCurrentPasswordChange={(val) => {
        setCurrentPasswordInput(val);
        setPasswordErrors((prev) => ({ ...prev, currentPassword: undefined }));
        setPasswordFeedback(null);
      }}
      onNewPasswordChange={(val) => {
        setNewPasswordInput(val);
        setPasswordErrors((prev) => ({ ...prev, newPassword: undefined }));
        setPasswordFeedback(null);
      }}
      onConfirmPasswordChange={(val) => {
        setConfirmPasswordInput(val);
        setPasswordErrors((prev) => ({ ...prev, confirmPassword: undefined }));
        setPasswordFeedback(null);
      }}
      onToggleCurrentPassword={() => setShowCurrentPassword((prev) => !prev)}
      onToggleNewPassword={() => setShowNewPassword((prev) => !prev)}
      onToggleConfirmPassword={() => setShowConfirmPassword((prev) => !prev)}
      onSubmitPasswordRequest={handleSubmitPasswordRequest}
      onConfirmPasswordChangeSubmit={handleConfirmPasswordChange}
      onCancelPasswordConfirm={() => setPasswordConfirmModalOpen(false)}
    />
  );
}
