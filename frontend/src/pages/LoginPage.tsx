import { Eye, EyeOff, KeyRound, LogIn } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Button, ButtonLink } from "../components/common/Button";
import { Card, CardBody } from "../components/common/Card";
import { useAuth } from "../context/AuthContext";

interface LoginLocationState {
  from?: string;
}

export function LoginPage() {
  const { user, isStaff, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = location.state as LoginLocationState | null;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (user) {
    if (routeState?.from && isStaff) {
      return <Navigate to={routeState.from} replace />;
    }
    return (
      <section className="section">
        <div className="container auth-page-wrap">
          <Card className="auth-card">
            <CardBody className="detail-card-body">
              <span className="eyebrow">Signed In</span>
              <h1>Welcome, {user.full_name}</h1>
              <p>
                Signed in as <strong>{user.email}</strong> (
                {user.role === "owner"
                  ? "Owner"
                  : user.role === "branch_manager"
                    ? `Branch Manager${user.branch ? ` · ${user.branch.name}` : ""}`
                    : "Customer"}
                ).
              </p>
              <div className="auth-actions-row">
                {isStaff ? (
                  <ButtonLink to="/manage/rooms" variant="primary">
                    Open Room Inventory
                  </ButtonLink>
                ) : null}
                <ButtonLink to="/rooms" variant="secondary">
                  Browse Public Rooms
                </ButtonLink>
              </div>
            </CardBody>
          </Card>
        </div>
      </section>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanedEmail = email.trim();
    if (!cleanedEmail || !password) {
      setError("Please enter both your email address and password.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const signedInUser = await login(cleanedEmail, password);
      const staffRole =
        signedInUser.role === "owner" || signedInUser.role === "branch_manager";
      if (staffRole) {
        const target =
          routeState?.from && routeState.from.startsWith("/manage")
            ? routeState.from
            : "/manage/rooms";
        navigate(target, { replace: true });
      } else {
        navigate("/rooms", { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="section">
      <div className="container auth-page-wrap">
        <Card className="auth-card">
          <CardBody className="detail-card-body">
            <div className="auth-header">
              <div className="state-panel-icon" aria-hidden="true">
                <KeyRound size={22} />
              </div>
              <div>
                <span className="eyebrow">Operations &amp; Management</span>
                <h1 style={{ fontSize: "clamp(1.5rem, 2.5vw, 2rem)", marginTop: "6px" }}>
                  Staff Sign In
                </h1>
              </div>
            </div>

            <p style={{ fontSize: "0.9375rem" }}>
              Sign in with your HotelHGrand Owner or Branch Manager credentials to manage branch
              room inventory, AC configurations, amenities, and pricing rules.
            </p>

            {error ? (
              <div className="avail-banner avail-banner-error" role="alert">
                {error}
              </div>
            ) : null}

            <form onSubmit={handleSubmit} className="avail-form" noValidate>
              <div className="field-group">
                <label htmlFor="login-email" className="field-label">
                  Email address
                </label>
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  className="input"
                  placeholder="srikanth@hotelhgrand.in"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>

              <div className="field-group">
                <label htmlFor="login-password" className="field-label">
                  Password
                </label>
                <div className="search-input-wrap">
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    className="input"
                    style={{ paddingRight: "44px" }}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                  <button
                    type="button"
                    className="search-clear-btn"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? (
                      <EyeOff size={16} aria-hidden="true" />
                    ) : (
                      <Eye size={16} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <Button type="submit" variant="primary" disabled={submitting}>
                <LogIn size={16} aria-hidden="true" />
                {submitting ? "Signing in..." : "Sign In"}
              </Button>
            </form>
          </CardBody>
        </Card>
      </div>
    </section>
  );
}
