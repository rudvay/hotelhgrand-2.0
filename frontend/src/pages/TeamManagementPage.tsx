import {
  Building2,
  CalendarCheck,
  Edit3,
  Plus,
  RefreshCw,
  ShieldCheck,
  Users,
  Wallet,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Button } from "../components/common/Button";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import { useAuth } from "../context/AuthContext";
import { useAsyncData } from "../hooks/useAsyncData";
import { fetchPublicBranches } from "../services/publicApi";
import {
  createSalaryPayment,
  createTeamEmployee,
  fetchSalaryPayments,
  fetchTeamEmployees,
  fetchTeamMeta,
  fetchTeamSummary,
  recordTeamAttendance,
  updateTeamEmployee,
  updateTeamEmployeePermissions,
} from "../services/teamApi";
import type { StaffPermissions, TeamEmployee } from "../types/api";
import { formatInr } from "../utils/format";

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function getCurrentMonthIso(): string {
  return new Date().toISOString().slice(0, 7);
}

function genRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `pay-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function TeamManagementPage() {
  const { user } = useAuth();
  const isOwner = user?.role === "owner";

  const [branchFilter, setBranchFilter] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [payPeriod, setPayPeriod] = useState<string>(getCurrentMonthIso());
  const [attendanceDate, setAttendanceDate] = useState<string>(getTodayIso());

  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Add / Edit Employee Modal
  const [empModalOpen, setEmpModalOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState<TeamEmployee | null>(null);
  const [empBranchId, setEmpBranchId] = useState<string>("");
  const [empName, setEmpName] = useState("");
  const [empPhone, setEmpPhone] = useState("");
  const [empEmail, setEmpEmail] = useState("");
  const [empAddress, setEmpAddress] = useState("");
  const [empEmergencyName, setEmpEmergencyName] = useState("");
  const [empEmergencyPhone, setEmpEmergencyPhone] = useState("");
  const [empRole, setEmpRole] = useState("Front Desk");
  const [empJoiningDate, setEmpJoiningDate] = useState(getTodayIso());
  const [empSalary, setEmpSalary] = useState("");
  const [empNotes, setEmpNotes] = useState("");
  const [savingEmp, setSavingEmp] = useState(false);

  // Salary Payment Modal
  const [salaryTarget, setSalaryTarget] = useState<TeamEmployee | null>(null);
  const [salAmount, setSalAmount] = useState("");
  const [salDate, setSalDate] = useState(getTodayIso());
  const [salMethod, setSalMethod] = useState("Bank Transfer");
  const [salRef, setSalRef] = useState("");
  const [salNotes, setSalNotes] = useState("");
  const [savingSalary, setSavingSalary] = useState(false);

  const effectiveBranchId = useMemo(() => {
    if (!isOwner) return user?.branch_id ?? null;
    const parsed = Number(branchFilter);
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
  }, [isOwner, user?.branch_id, branchFilter]);

  const branchesState = useAsyncData((signal) => fetchPublicBranches(signal), []);
  const metaState = useAsyncData((signal) => fetchTeamMeta(signal), []);
  const summaryState = useAsyncData(
    (signal) => fetchTeamSummary({ branch_id: effectiveBranchId, pay_period: payPeriod }, signal),
    [effectiveBranchId, payPeriod]
  );
  const employeesState = useAsyncData(
    (signal) =>
      fetchTeamEmployees(
        {
          branch_id: effectiveBranchId,
          employment_status: statusFilter || undefined,
          pay_period: payPeriod,
          q: searchQuery || undefined,
        },
        signal
      ),
    [effectiveBranchId, statusFilter, payPeriod, searchQuery]
  );
  const salaryLedgerState = useAsyncData(
    (signal) =>
      fetchSalaryPayments({ branch_id: effectiveBranchId, pay_period: payPeriod, limit: 25 }, signal),
    [effectiveBranchId, payPeriod]
  );

  const reloadAll = () => {
    summaryState.reload();
    employeesState.reload();
    salaryLedgerState.reload();
  };

  const openAddEmployee = () => {
    setFeedback(null);
    setEditingEmp(null);
    setEmpBranchId(
      effectiveBranchId ? String(effectiveBranchId) : String(branchesState.data?.[0]?.id ?? "")
    );
    setEmpName("");
    setEmpPhone("");
    setEmpEmail("");
    setEmpAddress("");
    setEmpEmergencyName("");
    setEmpEmergencyPhone("");
    setEmpRole("Front Desk");
    setEmpJoiningDate(getTodayIso());
    setEmpSalary("");
    setEmpNotes("");
    setEmpModalOpen(true);
  };

  const openEditEmployee = (emp: TeamEmployee) => {
    setFeedback(null);
    setEditingEmp(emp);
    setEmpBranchId(String(emp.branch_id));
    setEmpName(emp.full_name);
    setEmpPhone(emp.phone);
    setEmpEmail(emp.email ?? "");
    setEmpAddress(emp.address ?? "");
    setEmpEmergencyName(emp.emergency_contact_name ?? "");
    setEmpEmergencyPhone(emp.emergency_contact_phone ?? "");
    setEmpRole(emp.job_role);
    setEmpJoiningDate(emp.joining_date);
    setEmpSalary(String(emp.monthly_salary));
    setEmpNotes(emp.notes ?? "");
    setEmpModalOpen(true);
  };

  const handleSaveEmployee = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const salaryNum = Number(empSalary);
    if (!empName.trim() || !empPhone.trim() || !Number.isFinite(salaryNum) || salaryNum < 0) {
      setFeedback({ type: "error", text: "Provide full name, phone number, and valid salary >= 0." });
      return;
    }

    setSavingEmp(true);
    try {
      const payload = {
        branch_id: editingEmp ? undefined : isOwner ? Number(empBranchId) : user?.branch_id ?? undefined,
        full_name: empName.trim(),
        phone: empPhone.trim(),
        email: empEmail.trim() || null,
        address: empAddress.trim() || null,
        emergency_contact_name: empEmergencyName.trim() || null,
        emergency_contact_phone: empEmergencyPhone.trim() || null,
        job_role: empRole,
        joining_date: empJoiningDate,
        monthly_salary: salaryNum,
        notes: empNotes.trim() || null,
      };
      const resp = editingEmp
        ? await updateTeamEmployee(editingEmp.id, payload)
        : await createTeamEmployee(payload);
      setEmpModalOpen(false);
      setFeedback({ type: "success", text: resp.message });
      reloadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Could not save staff record.",
      });
    } finally {
      setSavingEmp(false);
    }
  };

  const handleToggleEmployment = async (emp: TeamEmployee) => {
    setBusyId(emp.id);
    setFeedback(null);
    try {
      const nextStatus = emp.is_active ? "inactive" : "active";
      const resp = await updateTeamEmployee(emp.id, { employment_status: nextStatus });
      setFeedback({ type: "success", text: resp.message });
      reloadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Could not update employment status.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAttendance = async (
    emp: TeamEmployee,
    status: "present" | "absent" | "half_day" | "leave"
  ) => {
    setBusyId(emp.id);
    setFeedback(null);
    try {
      const resp = await recordTeamAttendance({
        staff_id: emp.id,
        attendance_date: attendanceDate,
        status,
      });
      setFeedback({
        type: "success",
        text: `${emp.full_name} marked ${status.replace("_", " ")} (${resp.attendance.attendance_date}).`,
      });
      reloadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Could not save attendance.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePermission = async (emp: TeamEmployee, key: keyof StaffPermissions) => {
    if (!isOwner) return;
    setBusyId(emp.id);
    setFeedback(null);
    try {
      const resp = await updateTeamEmployeePermissions(emp.id, {
        [key]: !emp.permissions[key],
      });
      setFeedback({ type: "success", text: resp.message });
      reloadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Could not update staff permissions.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenSalaryModal = (emp: TeamEmployee) => {
    setFeedback(null);
    setSalaryTarget(emp);
    setSalAmount(emp.salary_outstanding > 0 ? String(emp.salary_outstanding) : String(emp.monthly_salary));
    setSalDate(getTodayIso());
    setSalMethod("Bank Transfer");
    setSalRef("");
    setSalNotes("");
  };

  const handlePaySalary = async (e: FormEvent) => {
    e.preventDefault();
    if (!salaryTarget) return;
    const amt = Number(salAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setFeedback({ type: "error", text: "Salary payment amount must be > 0." });
      return;
    }
    setSavingSalary(true);
    try {
      const resp = await createSalaryPayment({
        staff_id: salaryTarget.id,
        pay_period: payPeriod,
        amount: amt,
        payment_date: salDate,
        payment_method: salMethod,
        payment_reference: salRef.trim() || null,
        notes: salNotes.trim() || null,
        client_request_id: genRequestId(),
      });
      setSalaryTarget(null);
      setFeedback({ type: "success", text: resp.message });
      reloadAll();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Could not record salary payment.",
      });
    } finally {
      setSavingSalary(false);
    }
  };

  const summary = summaryState.data?.summary;
  const employees = employeesState.data?.employees ?? [];

  return (
    <section className="section">
      <div className="container">
        <header className="page-header">
          <div className="page-header-row">
            <div>
              <span className="eyebrow">
                {isOwner ? "Company Workforce & Payroll" : "Branch Staff & Payroll"}
              </span>
              <h1>Property Staff, Attendance &amp; Salary</h1>
              <p className="page-subtitle">
                {isOwner
                  ? "View branch staff directories, salary expenditure, attendance records, and manage operational staff permissions company-wide."
                  : `Manage non-login property staff, attendance, salary disbursements, and outstanding balances strictly for ${
                      user?.branch?.name ?? "your assigned branch"
                    }.`}
              </p>
            </div>
            <div className="ops-inline-badges">
              <Button variant="secondary" size="sm" onClick={reloadAll}>
                <RefreshCw size={15} aria-hidden="true" />
                Refresh
              </Button>
              <Button variant="primary" size="sm" onClick={openAddEmployee}>
                <Plus size={15} aria-hidden="true" />
                Add Staff Member
              </Button>
            </div>
          </div>
        </header>

        {feedback ? (
          <div
            className={`avail-banner ${
              feedback.type === "success" ? "avail-banner-success" : "avail-banner-error"
            }`}
            role={feedback.type === "error" ? "alert" : "status"}
            style={{ marginBottom: "var(--space-4)" }}
          >
            <span>{feedback.text}</span>
          </div>
        ) : null}

        {/* Filters */}
        <div className="filter-bar" style={{ marginBottom: "var(--space-4)" }}>
          {isOwner ? (
            <div className="field-group">
              <label htmlFor="team-branch-filter" className="field-label">Branch</label>
              <select
                id="team-branch-filter"
                className="select"
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
              >
                <option value="">All Branches</option>
                {(branchesState.data ?? []).map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="field-group">
              <span className="field-label">Branch</span>
              <span className="badge badge-gold">
                <Building2 size={13} aria-hidden="true" />
                {user?.branch?.name ?? `Branch #${user?.branch_id}`}
              </span>
            </div>
          )}

          <div className="field-group">
            <label htmlFor="team-pay-period" className="field-label">Pay Period (YYYY-MM)</label>
            <input
              id="team-pay-period"
              type="month"
              className="input"
              value={payPeriod}
              onChange={(e) => setPayPeriod(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label htmlFor="team-att-date" className="field-label">Attendance Date</label>
            <input
              id="team-att-date"
              type="date"
              className="input"
              value={attendanceDate}
              onChange={(e) => setAttendanceDate(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label htmlFor="team-status-filter" className="field-label">Employment Status</label>
            <select
              id="team-status-filter"
              className="select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">All (Preserves History)</option>
              <option value="active">Active only</option>
              <option value="inactive">Inactive only</option>
            </select>
          </div>

          <div className="field-group">
            <label htmlFor="team-search" className="field-label">Search Staff</label>
            <input
              id="team-search"
              type="search"
              className="input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Name, phone, or role..."
            />
          </div>
        </div>

        {/* KPI Cards */}
        {summary ? (
          <div className="grid grid-4" style={{ marginBottom: "var(--space-5)" }}>
            <div className="ops-section-card">
              <span className="eyebrow">Workforce</span>
              <div className="price-figure" style={{ marginTop: "6px" }}>{summary.active_staff_count}</div>
              <div className="ops-cell-secondary">Active ({summary.inactive_staff_count} inactive preserved)</div>
            </div>
            <div className="ops-section-card">
              <span className="eyebrow">Payroll Paid ({payPeriod})</span>
              <div className="price-figure" style={{ marginTop: "6px" }}>{formatInr(summary.salary_paid)}</div>
              <div className="ops-cell-secondary">Monthly budget: {formatInr(summary.monthly_salary_commitment)}</div>
            </div>
            <div className="ops-section-card">
              <span className="eyebrow">Salary Outstanding</span>
              <div className="price-figure" style={{ marginTop: "6px", color: summary.salary_outstanding > 0 ? "var(--color-warning)" : "var(--color-success)" }}>
                {formatInr(summary.salary_outstanding)}
              </div>
              <div className="ops-cell-secondary">Due for active staff in {payPeriod}</div>
            </div>
            <div className="ops-section-card">
              <span className="eyebrow">Attendance Today</span>
              <div className="price-figure" style={{ fontSize: "1.15rem", marginTop: "8px" }}>
                {summary.attendance_today.present} Present · {summary.attendance_today.half_day} Half ·{" "}
                {summary.attendance_today.absent + summary.attendance_today.leave} Off
              </div>
            </div>
          </div>
        ) : null}

        {/* Employee Directory */}
        <div className="ops-section-card" style={{ marginBottom: "var(--space-5)" }}>
          <div className="ops-section-header">
            <div>
              <span className="eyebrow">Staff Directory</span>
              <h2 style={{ fontSize: "1.2rem" }}>Property Team Members</h2>
            </div>
            <Users size={18} aria-hidden="true" />
          </div>

          {employeesState.loading && employees.length === 0 ? (
            <LoadingState label="Loading staff directory..." />
          ) : employeesState.error ? (
            <ErrorState title="Could not load staff" message={employeesState.error} onRetry={reloadAll} />
          ) : employees.length === 0 ? (
            <EmptyState
              icon={<Users size={22} />}
              title="No staff records match filters"
              message="Add property team members to track attendance, roles, and monthly payroll."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Staff Member</th>
                    <th>Role &amp; Joining</th>
                    <th>Contact &amp; Emergency</th>
                    <th>Salary ({payPeriod})</th>
                    <th>Attendance ({attendanceDate})</th>
                    {isOwner ? <th>Permissions (Owner)</th> : null}
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {employees.map((emp) => {
                    const busy = busyId === emp.id;
                    return (
                      <tr key={emp.id}>
                        <td>
                          <strong>{emp.full_name}</strong>
                          <div className="ops-inline-badges" style={{ marginTop: "4px" }}>
                            <span className={`badge ${emp.is_active ? "badge-success" : "badge-danger"}`}>
                              {emp.is_active ? "Active" : "Inactive"}
                            </span>
                            {isOwner && emp.branch ? (
                              <span className="badge badge-navy">{emp.branch.name}</span>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <strong>{emp.job_role}</strong>
                          <div className="ops-cell-secondary">Joined {emp.joining_date}</div>
                        </td>
                        <td>
                          <div>{emp.phone}</div>
                          {emp.address ? <div className="ops-cell-secondary">{emp.address}</div> : null}
                          {emp.emergency_contact_phone ? (
                            <div className="ops-cell-secondary">
                              ICE: {emp.emergency_contact_name ? `${emp.emergency_contact_name} · ` : ""}
                              {emp.emergency_contact_phone}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <div>Base: <strong>{formatInr(emp.monthly_salary)}</strong></div>
                          <div className="ops-cell-secondary">Paid: {formatInr(emp.paid_in_period)}</div>
                          <div className="ops-cell-secondary">
                            Due: <strong>{formatInr(emp.salary_outstanding)}</strong>
                          </div>
                        </td>
                        <td>
                          {emp.is_active ? (
                            <div className="ops-inline-badges" style={{ gap: "4px" }}>
                              {(["present", "half_day", "leave", "absent"] as const).map((st) => (
                                <Button
                                  key={st}
                                  variant={emp.attendance_today === st ? "primary" : "secondary"}
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void handleMarkAttendance(emp, st)}
                                >
                                  {st === "half_day" ? "Half" : st.charAt(0).toUpperCase() + st.slice(1)}
                                </Button>
                              ))}
                            </div>
                          ) : (
                            <span className="ops-cell-secondary">Inactive</span>
                          )}
                        </td>
                        {isOwner ? (
                          <td>
                            <div className="ops-inline-badges" style={{ gap: "4px" }}>
                              {(
                                [
                                  ["can_manage_front_desk", "Desk"],
                                  ["can_manage_housekeeping", "HK"],
                                  ["can_manage_maintenance", "Maint"],
                                  ["can_handle_cash", "Cash"],
                                ] as const
                              ).map(([permKey, label]) => (
                                <Button
                                  key={permKey}
                                  variant={emp.permissions[permKey] ? "primary" : "ghost"}
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void handleTogglePermission(emp, permKey)}
                                >
                                  <ShieldCheck size={12} aria-hidden="true" />
                                  {label}
                                </Button>
                              ))}
                            </div>
                          </td>
                        ) : null}
                        <td>
                          <div className="ops-inline-badges" style={{ gap: "6px" }}>
                            <Button variant="secondary" size="sm" onClick={() => openEditEmployee(emp)}>
                              <Edit3 size={13} aria-hidden="true" />
                              Edit
                            </Button>
                            <Button variant="primary" size="sm" onClick={() => handleOpenSalaryModal(emp)}>
                              <Wallet size={13} aria-hidden="true" />
                              Pay Salary
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleToggleEmployment(emp)}
                            >
                              {emp.is_active ? "Deactivate" : "Reactivate"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Owner-Only Branch Payroll Comparison */}
        {isOwner && (summaryState.data?.by_branch?.length ?? 0) > 0 ? (
          <div className="ops-section-card" style={{ marginBottom: "var(--space-5)" }}>
            <span className="eyebrow">Owner Overview</span>
            <h2 style={{ fontSize: "1.2rem", marginBottom: "var(--space-3)" }}>
              Salary Expenditure by Branch ({payPeriod})
            </h2>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Branch</th>
                    <th>Active Staff</th>
                    <th>Monthly Commitment</th>
                    <th>Paid</th>
                    <th>Outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  {summaryState.data!.by_branch.map((b) => (
                    <tr key={b.branch_id}>
                      <td><strong>{b.branch_name}</strong> ({b.branch_code})</td>
                      <td>{b.active_staff_count}</td>
                      <td>{formatInr(b.monthly_commitment)}</td>
                      <td>{formatInr(b.salary_paid)}</td>
                      <td><strong>{formatInr(b.salary_outstanding)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {/* Salary Disbursement History */}
        <div className="ops-section-card">
          <div className="ops-section-header">
            <div>
              <span className="eyebrow">Payroll Ledger</span>
              <h2 style={{ fontSize: "1.2rem" }}>Salary Payment History ({payPeriod})</h2>
            </div>
            <CalendarCheck size={18} aria-hidden="true" />
          </div>
          {(salaryLedgerState.data?.salary_payments?.length ?? 0) === 0 ? (
            <p className="field-hint">No salary payments recorded for {payPeriod} yet.</p>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Employee</th>
                    {isOwner ? <th>Branch</th> : null}
                    <th>Period</th>
                    <th>Method</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {salaryLedgerState.data!.salary_payments.map((sp) => (
                    <tr key={sp.id}>
                      <td>{sp.payment_date}</td>
                      <td><strong>{sp.staff_name}</strong> ({sp.job_role})</td>
                      {isOwner ? <td>{sp.branch_name}</td> : null}
                      <td>{sp.pay_period}</td>
                      <td>{sp.payment_method}</td>
                      <td><strong>{formatInr(sp.amount)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Add / Edit Employee Modal */}
        {empModalOpen ? (
          <div className="modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) setEmpModalOpen(false); }}>
            <div className="modal-dialog modal-dialog-lg" role="dialog" aria-modal="true" aria-labelledby="team-emp-modal-title">
              <div className="modal-header">
                <div>
                  <span className="eyebrow">Staff Profile</span>
                  <h2 id="team-emp-modal-title" style={{ fontSize: "1.3rem" }}>
                    {editingEmp ? `Edit ${editingEmp.full_name}` : "Add Property Staff Member"}
                  </h2>
                </div>
                <button type="button" className="icon-btn" onClick={() => setEmpModalOpen(false)} aria-label="Close">
                  &times;
                </button>
              </div>
              <form onSubmit={handleSaveEmployee} className="modal-body">
                {!editingEmp && isOwner ? (
                  <div className="field-group">
                    <label htmlFor="emp-branch" className="field-label">Branch</label>
                    <select id="emp-branch" className="select" value={empBranchId} onChange={(e) => setEmpBranchId(e.target.value)} required>
                      {(branchesState.data ?? []).map((b) => (
                        <option key={b.id} value={String(b.id)}>{b.name} ({b.code})</option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div className="booking-review-grid">
                  <div className="field-group">
                    <label htmlFor="emp-name" className="field-label">Full Name</label>
                    <input id="emp-name" className="input" value={empName} onChange={(e) => setEmpName(e.target.value)} required />
                  </div>
                  <div className="field-group">
                    <label htmlFor="emp-phone" className="field-label">Contact Phone</label>
                    <input id="emp-phone" className="input" value={empPhone} onChange={(e) => setEmpPhone(e.target.value)} required />
                  </div>
                  <div className="field-group">
                    <label htmlFor="emp-role" className="field-label">Job Role</label>
                    <select id="emp-role" className="select" value={empRole} onChange={(e) => setEmpRole(e.target.value)}>
                      {(metaState.data?.job_roles ?? [
                        "Front Desk",
                        "Housekeeping",
                        "Maintenance",
                        "Security",
                        "Kitchen & Stewarding",
                        "Duty Supervisor",
                        "Night Auditor",
                        "Other",
                      ]).map((r) => (
                        <option key={r} value={r}>{r}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="emp-salary" className="field-label">Monthly Salary (INR)</label>
                    <input id="emp-salary" type="number" step="0.01" min="0" className="input" value={empSalary} onChange={(e) => setEmpSalary(e.target.value)} required />
                  </div>
                  <div className="field-group">
                    <label htmlFor="emp-joining" className="field-label">Joining Date</label>
                    <input id="emp-joining" type="date" className="input" value={empJoiningDate} onChange={(e) => setEmpJoiningDate(e.target.value)} required />
                  </div>
                  <div className="field-group">
                    <label htmlFor="emp-email" className="field-label">Email (Optional)</label>
                    <input id="emp-email" type="email" className="input" value={empEmail} onChange={(e) => setEmpEmail(e.target.value)} />
                  </div>
                  <div className="field-group">
                    <label htmlFor="emp-ice-name" className="field-label">Emergency Contact Name</label>
                    <input id="emp-ice-name" className="input" value={empEmergencyName} onChange={(e) => setEmpEmergencyName(e.target.value)} />
                  </div>
                  <div className="field-group">
                    <label htmlFor="emp-ice-phone" className="field-label">Emergency Contact Phone</label>
                    <input id="emp-ice-phone" className="input" value={empEmergencyPhone} onChange={(e) => setEmpEmergencyPhone(e.target.value)} />
                  </div>
                </div>
                <div className="field-group">
                  <label htmlFor="emp-address" className="field-label">Residential Address</label>
                  <input id="emp-address" className="input" value={empAddress} onChange={(e) => setEmpAddress(e.target.value)} />
                </div>
                <div className="field-group">
                  <label htmlFor="emp-notes" className="field-label">Internal Notes</label>
                  <input id="emp-notes" className="input" value={empNotes} onChange={(e) => setEmpNotes(e.target.value)} />
                </div>
                <div className="modal-footer">
                  <Button type="button" variant="ghost" onClick={() => setEmpModalOpen(false)}>Cancel</Button>
                  <Button type="submit" variant="primary" disabled={savingEmp}>
                    {savingEmp ? "Saving..." : "Save Staff Record"}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        ) : null}

        {/* Salary Payment Modal */}
        {salaryTarget ? (
          <div className="modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) setSalaryTarget(null); }}>
            <div className="modal-dialog modal-dialog-md" role="dialog" aria-modal="true" aria-labelledby="sal-modal-title">
              <div className="modal-header">
                <div>
                  <span className="eyebrow">Payroll Disbursement</span>
                  <h2 id="sal-modal-title" style={{ fontSize: "1.3rem" }}>Pay {salaryTarget.full_name}</h2>
                </div>
                <button type="button" className="icon-btn" onClick={() => setSalaryTarget(null)} aria-label="Close">&times;</button>
              </div>
              <form onSubmit={handlePaySalary} className="modal-body">
                <div className="booking-review-grid">
                  <div className="booking-review-item">
                    <span className="field-label">Monthly Salary</span>
                    <strong>{formatInr(salaryTarget.monthly_salary)}</strong>
                  </div>
                  <div className="booking-review-item">
                    <span className="field-label">Outstanding ({payPeriod})</span>
                    <strong>{formatInr(salaryTarget.salary_outstanding)}</strong>
                  </div>
                </div>
                <div className="booking-review-grid">
                  <div className="field-group">
                    <label htmlFor="sal-amt" className="field-label">Amount (INR)</label>
                    <input id="sal-amt" type="number" step="0.01" min="0.01" className="input" value={salAmount} onChange={(e) => setSalAmount(e.target.value)} required />
                  </div>
                  <div className="field-group">
                    <label htmlFor="sal-date" className="field-label">Payment Date</label>
                    <input id="sal-date" type="date" className="input" value={salDate} onChange={(e) => setSalDate(e.target.value)} required />
                  </div>
                  <div className="field-group">
                    <label htmlFor="sal-method" className="field-label">Payment Method</label>
                    <select id="sal-method" className="select" value={salMethod} onChange={(e) => setSalMethod(e.target.value)}>
                      {(metaState.data?.payment_methods ?? ["Cash", "UPI", "Bank Transfer", "Card", "Cheque"]).map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="sal-ref" className="field-label">Reference (Optional)</label>
                    <input id="sal-ref" className="input" value={salRef} onChange={(e) => setSalRef(e.target.value)} />
                  </div>
                </div>
                <div className="field-group">
                  <label htmlFor="sal-notes" className="field-label">Notes</label>
                  <input id="sal-notes" className="input" value={salNotes} onChange={(e) => setSalNotes(e.target.value)} />
                </div>
                <div className="modal-footer">
                  <Button type="button" variant="ghost" onClick={() => setSalaryTarget(null)}>Cancel</Button>
                  <Button type="submit" variant="primary" disabled={savingSalary}>
                    {savingSalary ? "Recording..." : "Record Salary Payment"}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
