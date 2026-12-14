import type { AuthUser, UserRole } from "../types/api";

export const STAFF_ROLES: readonly UserRole[] = ["owner", "branch_manager"];
export const OWNER_ROLES: readonly UserRole[] = ["owner"];

export type RouteAccessDecision =
  | "loading"
  | "unauthenticated"
  | "forbidden"
  | "authorized";

export function isStaffRole(user: AuthUser | null): boolean {
  return user !== null && STAFF_ROLES.includes(user.role);
}

export function isOwnerRole(user: AuthUser | null): boolean {
  return user !== null && user.role === "owner";
}

export function evaluateRouteAccess(
  user: AuthUser | null,
  loading: boolean,
  allowedRoles: readonly UserRole[]
): RouteAccessDecision {
  if (loading) {
    return "loading";
  }
  if (!user) {
    return "unauthenticated";
  }
  if (!allowedRoles.includes(user.role)) {
    return "forbidden";
  }
  return "authorized";
}

export function resolvePostLoginPath(user: AuthUser, from?: string): string {
  if (isStaffRole(user)) {
    return from && from.startsWith("/manage") ? from : "/manage/rooms";
  }
  return "/rooms";
}
