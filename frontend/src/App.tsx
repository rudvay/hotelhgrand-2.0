import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ProtectedRoute } from "./components/auth/ProtectedRoute";
import { Layout } from "./components/layout/Layout";
import { AuthProvider } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { BranchesPage } from "./pages/BranchesPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { OperationsPage } from "./pages/OperationsPage";
import { RoomDetailsPage } from "./pages/RoomDetailsPage";
import { RoomManagementPage } from "./pages/RoomManagementPage";
import { RoomsPage } from "./pages/RoomsPage";
import { STAFF_ROLES } from "./utils/access";

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <Layout>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/branches" element={<BranchesPage />} />
              <Route path="/rooms" element={<RoomsPage />} />
              <Route path="/rooms/:roomId" element={<RoomDetailsPage />} />
              <Route path="/login" element={<LoginPage />} />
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
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Layout>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
