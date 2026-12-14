import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ApiError, clearStoredTokens, getStoredTokens, registerUnauthorizedHandler } from "../services/api";
import { fetchCurrentUser, loginWithCredentials, logoutSession } from "../services/authApi";
import type { AuthUser, StaffPortalRole } from "../types/api";
import { isStaffRole } from "../utils/access";

export interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  isStaff: boolean;
  login: (email: string, password: string, expectedRole?: StaffPortalRole) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  updateUser?: (nextUser: AuthUser) => void;
  clearSession?: () => void;
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(getStoredTokens()));

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      setUser(null);
    });
    return () => {
      registerUnauthorizedHandler(null);
    };
  }, []);

  const refreshProfile = useCallback(async () => {
    const tokens = getStoredTokens();
    if (!tokens) {
      setUser(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const profile = await fetchCurrentUser();
      setUser(profile);
    } catch {
      clearStoredTokens();
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!getStoredTokens()) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    fetchCurrentUser(controller.signal)
      .then((profile) => {
        if (!controller.signal.aborted) {
          setUser(profile);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          clearStoredTokens();
          setUser(null);
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, []);

  const login = useCallback(
    async (
      email: string,
      password: string,
      expectedRole?: StaffPortalRole
    ): Promise<AuthUser> => {
      const response = await loginWithCredentials(email, password, expectedRole);
      let resolvedUser = response.user;
      try {
        resolvedUser = await fetchCurrentUser();
      } catch {
        resolvedUser = response.user;
      }

      if (
        expectedRole &&
        (resolvedUser.role !== expectedRole ||
          (expectedRole === "branch_manager" && resolvedUser.branch_id === null))
      ) {
        clearStoredTokens();
        setUser(null);
        throw new ApiError(
          403,
          "forbidden_role",
          "You do not have permission to sign in through this portal."
        );
      }

      setUser(resolvedUser);
      return resolvedUser;
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await logoutSession();
    } catch {
      clearStoredTokens();
    } finally {
      setUser(null);
    }
  }, []);

  const updateUser = useCallback((nextUser: AuthUser) => {
    setUser(nextUser);
  }, []);

  const clearSession = useCallback(() => {
    clearStoredTokens();
    setUser(null);
  }, []);

  const isStaff = isStaffRole(user);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      isStaff,
      login,
      logout,
      refreshProfile,
      updateUser,
      clearSession,
    }),
    [user, loading, isStaff, login, logout, refreshProfile, updateUser, clearSession]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider.");
  }
  return ctx;
}
