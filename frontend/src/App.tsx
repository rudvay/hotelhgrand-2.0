import { useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ProtectedRoute } from "./components/auth/ProtectedRoute";
import { Layout } from "./components/layout/Layout";
import { AuthProvider } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { BranchesPage } from "./pages/BranchesPage";
import { BranchManagementPage } from "./pages/BranchManagementPage";
import { CategoriesPage } from "./pages/CategoriesPage";
import { CategoryDetailsPage } from "./pages/CategoryDetailsPage";
import { CategoryGuestBookingPage } from "./pages/CategoryGuestBookingPage";
import { ExpenseManagementPage } from "./pages/ExpenseManagementPage";
import { GuestConfirmationPage } from "./pages/GuestConfirmationPage";
import { GuestPaymentPage } from "./pages/GuestPaymentPage";
import { HomePage } from "./pages/HomePage";
import { ManagerLoginPage, OwnerLoginPage } from "./pages/LoginPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { OperationsPage } from "./pages/OperationsPage";
import { OwnerSettingsPage } from "./pages/OwnerSettingsPage";
import { RoomManagementPage } from "./pages/RoomManagementPage";
import { StaffManagementPage } from "./pages/StaffManagementPage";
import { OWNER_ROLES, STAFF_ROLES } from "./utils/access";

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo(0, 0);
    }
  }, [pathname]);
  return null;
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <ScrollToTop />
          <Layout>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/branches" element={<BranchesPage />} />
              <Route path="/categories" element={<CategoriesPage />} />
              <Route path="/categories/:categoryId" element={<CategoryDetailsPage />} />
              <Route path="/categories/:categoryId/book" element={<CategoryGuestBookingPage />} />
              <Route path="/rooms" element={<CategoriesPage />} />
              <Route path="/rooms/:roomId" element={<Navigate to="/categories" replace />} />
              <Route path="/rooms/:roomId/book" element={<Navigate to="/categories" replace />} />
              <Route path="/bookings/:bookingReference/payment" element={<GuestPaymentPage />} />
              <Route
                path="/bookings/:bookingReference/confirmation"
                element={<GuestConfirmationPage />}
              />
              <Route path="/owner/login" element={<OwnerLoginPage />} />
              <Route path="/manager/login" element={<ManagerLoginPage />} />
              <Route
                path="/manage/operations"
                element={
                  <ProtectedRoute allowedRoles={STAFF_ROLES}>
                    <OperationsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/manage/rooms"
                element={
                  <ProtectedRoute allowedRoles={STAFF_ROLES}>
                    <RoomManagementPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/manage/staff"
                element={
                  <ProtectedRoute allowedRoles={OWNER_ROLES}>
                    <StaffManagementPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/manage/expenses"
                element={
                  <ProtectedRoute allowedRoles={OWNER_ROLES}>
                    <ExpenseManagementPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/manage/branches"
                element={
                  <ProtectedRoute allowedRoles={OWNER_ROLES}>
                    <BranchManagementPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/manage/settings"
                element={
                  <ProtectedRoute allowedRoles={OWNER_ROLES}>
                    <OwnerSettingsPage />
                  </ProtectedRoute>
                }
              />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Layout>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
