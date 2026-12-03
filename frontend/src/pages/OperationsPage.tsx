import {
  AlertTriangle,
  BedDouble,
  Building2,
  CalendarCheck2,
  IndianRupee,
  RefreshCw,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, ButtonLink } from "../components/common/Button";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import {
  BookingLifecycleActions,
  type BookingLifecycleActionKind,
} from "../components/operations/BookingLifecycleActions";
import { BookingPaymentsPanel } from "../components/operations/BookingPaymentsPanel";
import {
  BookingOverviewFilters,
  EMPTY_BOOKING_FILTERS,
  hasActiveBookingFilters,
  type BookingFilterState,
} from "../components/operations/BookingOverviewFilters";
import { BookingOverviewTable } from "../components/operations/BookingOverviewTable";
import {
  BranchComparisonTable,
  type BranchComparisonRow,
} from "../components/operations/BranchComparisonTable";
import {
  OperationsKpiGrid,
  type OperationsKpiItem,
} from "../components/operations/OperationsKpiGrid";
import {
  RoomStatusActionsPanel,
} from "../components/operations/RoomStatusActionsPanel";
import { RoomStatusStrip } from "../components/operations/RoomStatusStrip";
import { useAuth } from "../context/AuthContext";
import { useAsyncData } from "../hooks/useAsyncData";
import { ApiError } from "../services/api";
import { fetchStaffRooms, patchStaffRoomStatus } from "../services/inventoryApi";
import {
  checkInBooking,
  checkOutBooking,
  createPayment,
  extendBooking,
  fetchBookingPayments,
  fetchBookings,
  fetchPaymentSummary,
  refundPayment,
  updatePaymentStatus,
  type BookingsListFilters,
} from "../services/operationsApi";
import { fetchPublicBranches } from "../services/publicApi";
import type {
  AuthUser,
  BookingFinancialSummary,
  BookingPaymentsResponse,
  BookingsListResponse,
  CreatePaymentPayload,
  ExtendBookingPayload,
  ExtendBookingResponse,
  PaymentRecord,
  PaymentSummaryResponse,
  PublicBranch,
  RefundPaymentPayload,
  StaffBooking,
  StaffRoom,
  UpdatePaymentStatusPayload,
} from "../types/api";
import { formatInr } from "../utils/format";
import {
  buildBranchComparisonRows,
  buildBranchManagerOperationsKpis,
  buildOwnerOperationsKpis,
  canFailPendingPayment,
  canManuallyUpdateRoomStatus,
  formatBookingDateTime,
  getCheckInBlockReason,
  getCheckOutBlockReason,
  getCompletePendingPaymentBlockReason,
  getPaymentMethodLabel,
  getPaymentStatusLabel,
  getPropertyCurrentDateKey,
  getRoomStatusLabel,
  isManualRoomStatusTarget,
  parseInrInputToPaise,
  propertyDateToEndBound,
  propertyDateToIsoRange,
  propertyDateToStartBound,
  resolveOperationsScope,
  summarizeRoomOperationalStatuses,
  validateBookingExtension,
  validatePaymentCreationInput,
  validatePaymentRefundInput,
  validatePropertyDateRange,
  validateRefundReason,
  type BranchOperationalMetricsInput,
  type ManualRoomStatusTarget,
  type OperationsRoleScope,
  type RoomStatusSummary,
} from "../utils/operations";

const DEFAULT_BOOKINGS_PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 280;
const EMPTY_BRANCHES: readonly PublicBranch[] = [];

export interface OperationsBookingCounts {
  checkedInStaysCount: number | null;
  todayCheckInsCount: number | null;
  error: string | null;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function extractErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function buildOperationsBookingQueryFilters(params: {
  filters: BookingFilterState;
  debouncedSearch: string;
  branchId: number | null;
  page: number;
  limit?: number;
}): BookingsListFilters | null {
  const { filters, debouncedSearch, branchId, page, limit = DEFAULT_BOOKINGS_PAGE_SIZE } = params;
  const validation = validatePropertyDateRange(filters.check_in_from, filters.check_in_to);
  if (!validation.valid) {
    return null;
  }

  const checkInFrom = filters.check_in_from.trim()
    ? propertyDateToStartBound(filters.check_in_from) ?? undefined
    : undefined;
  const checkInTo = filters.check_in_to.trim()
    ? propertyDateToEndBound(filters.check_in_to) ?? undefined
    : undefined;

  return {
    branch_id: branchId,
    q: debouncedSearch.trim() || undefined,
    status: filters.status || undefined,
    booking_type: filters.booking_type || undefined,
    booking_source: filters.booking_source || undefined,
    check_in_from: checkInFrom,
    check_in_to: checkInTo,
    page,
    limit,
  };
}

export async function fetchOperationsBookingCounts(options: {
  branchId: number | null;
  todayRange: { from: string; to: string };
  includeTodayCheckIns: boolean;
  signal?: AbortSignal;
}): Promise<OperationsBookingCounts> {
  const { branchId, todayRange, includeTodayCheckIns, signal } = options;

  const checkedInPromise = fetchBookings(
    {
      branch_id: branchId,
      status: "checked_in",
      page: 1,
      limit: 1,
    },
    signal
  );

  const pendingTodayPromise = includeTodayCheckIns
    ? fetchBookings(
        {
          branch_id: branchId,
          status: "pending",
          check_in_from: todayRange.from,
          check_in_to: todayRange.to,
          page: 1,
          limit: 1,
        },
        signal
      )
    : Promise.resolve(null);

  const confirmedTodayPromise = includeTodayCheckIns
    ? fetchBookings(
        {
          branch_id: branchId,
          status: "confirmed",
          check_in_from: todayRange.from,
          check_in_to: todayRange.to,
          page: 1,
          limit: 1,
        },
        signal
      )
    : Promise.resolve(null);

  const [checkedInSettled, pendingTodaySettled, confirmedTodaySettled] = await Promise.allSettled([
    checkedInPromise,
    pendingTodayPromise,
    confirmedTodayPromise,
  ]);

  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  const errors: string[] = [];
  let checkedInStaysCount: number | null = null;
  if (checkedInSettled.status === "fulfilled") {
    checkedInStaysCount = checkedInSettled.value.pagination.total;
  } else {
    if (isAbortError(checkedInSettled.reason)) {
      throw checkedInSettled.reason;
    }
    errors.push(
      extractErrorMessage(checkedInSettled.reason, "Unable to load checked-in stay count.")
    );
  }

  let todayCheckInsCount: number | null = null;
  if (includeTodayCheckIns) {
    if (pendingTodaySettled.status === "rejected" && isAbortError(pendingTodaySettled.reason)) {
      throw pendingTodaySettled.reason;
    }
    if (
      confirmedTodaySettled.status === "rejected" &&
      isAbortError(confirmedTodaySettled.reason)
    ) {
      throw confirmedTodaySettled.reason;
    }

    if (
      pendingTodaySettled.status === "fulfilled" &&
      confirmedTodaySettled.status === "fulfilled" &&
      pendingTodaySettled.value &&
      confirmedTodaySettled.value
    ) {
      todayCheckInsCount =
        pendingTodaySettled.value.pagination.total +
        confirmedTodaySettled.value.pagination.total;
    } else {
      todayCheckInsCount = null;
      if (pendingTodaySettled.status === "rejected") {
        errors.push(
          extractErrorMessage(
            pendingTodaySettled.reason,
            "Unable to load today's pending check-in count."
          )
        );
      }
      if (confirmedTodaySettled.status === "rejected") {
        errors.push(
          extractErrorMessage(
            confirmedTodaySettled.reason,
            "Unable to load today's confirmed check-in count."
          )
        );
      }
    }
  }

  return {
    checkedInStaysCount,
    todayCheckInsCount,
    error: errors.length > 0 ? errors.join(" ") : null,
  };
}

export async function fetchOwnerBranchMetrics(options: {
  branches: readonly PublicBranch[];
  todayRange: { from: string; to: string };
  signal?: AbortSignal;
}): Promise<Record<number, BranchOperationalMetricsInput>> {
  const { branches, todayRange, signal } = options;
  if (branches.length === 0) {
    return {};
  }

  const settledPerBranch = await Promise.all(
    branches.map(async (branch) => {
      const [paymentResult, bookingsResult] = await Promise.allSettled([
        fetchPaymentSummary(
          {
            branch_id: branch.id,
            start_date: todayRange.from,
            end_date: todayRange.to,
          },
          signal
        ),
        fetchBookings(
          {
            branch_id: branch.id,
            page: 1,
            limit: 1,
          },
          signal
        ),
      ]);

      if (signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }

      if (paymentResult.status === "rejected" && isAbortError(paymentResult.reason)) {
        throw paymentResult.reason;
      }
      if (bookingsResult.status === "rejected" && isAbortError(bookingsResult.reason)) {
        throw bookingsResult.reason;
      }

      return {
        branchId: branch.id,
        metrics: {
          paymentSummary: paymentResult.status === "fulfilled" ? paymentResult.value : null,
          bookingsResponse: bookingsResult.status === "fulfilled" ? bookingsResult.value : null,
        } satisfies BranchOperationalMetricsInput,
      };
    })
  );

  const byId: Record<number, BranchOperationalMetricsInput> = {};
  for (const item of settledPerBranch) {
    byId[item.branchId] = item.metrics;
  }
  return byId;
}

export interface RoomStatusMutationInput {
  roomId: number;
  targetStatus: ManualRoomStatusTarget;
  notes?: string | null;
  scope: OperationsRoleScope;
  rooms: readonly StaffRoom[];
  busyRoomId: number | null;
  inFlightRef?: { current: number | null };
  setBusyRoomId: (roomId: number | null) => void;
  setSuccessMessage: (message: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  reloadRooms: () => void | Promise<void>;
}

/**
 * Execute a role-scoped room operational status update without optimistic local state mutation,
 * guarding against same-tick duplicate calls via inFlightRef and refreshing room loaders on
 * success or 409 conflict.
 */
export async function executeRoomStatusUpdate(
  input: RoomStatusMutationInput
): Promise<StaffRoom | null> {
  const {
    roomId,
    targetStatus,
    notes,
    scope,
    rooms,
    busyRoomId,
    inFlightRef,
    setBusyRoomId,
    setSuccessMessage,
    setErrorMessage,
    reloadRooms,
  } = input;

  if (busyRoomId !== null || (inFlightRef !== undefined && inFlightRef.current !== null)) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    setSuccessMessage(null);
    setErrorMessage("Your account does not have an authorized branch scope to update rooms.");
    return null;
  }

  if (!isManualRoomStatusTarget(targetStatus)) {
    setSuccessMessage(null);
    setErrorMessage("Selected operational status cannot be applied manually.");
    return null;
  }

  const targetRoom = rooms.find((room) => room.id === roomId) ?? null;

  if (scope.isBranchManager) {
    if (!targetRoom || targetRoom.branch_id !== scope.effectiveBranchId) {
      setSuccessMessage(null);
      setErrorMessage("Branch managers can only update rooms in their assigned branch.");
      return null;
    }
  }

  if (targetRoom && !canManuallyUpdateRoomStatus(targetRoom)) {
    setSuccessMessage(null);
    setErrorMessage(
      `Room ${targetRoom.room_number} is currently occupied by a checked-in booking and cannot be updated manually.`
    );
    return null;
  }

  if (inFlightRef) {
    inFlightRef.current = roomId;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setBusyRoomId(roomId);

  try {
    const updatedRoom =
      notes !== undefined
        ? await patchStaffRoomStatus(roomId, targetStatus, notes)
        : await patchStaffRoomStatus(roomId, targetStatus);

    try {
      await reloadRooms();
    } catch (reloadErr) {
      setSuccessMessage(null);
      setErrorMessage(
        reloadErr instanceof Error && reloadErr.message
          ? `Room ${updatedRoom.room_number} updated, but refreshing live room data failed: ${reloadErr.message}`
          : `Room ${updatedRoom.room_number} updated, but refreshing live room data failed.`
      );
      return updatedRoom;
    }

    const statusLabel = getRoomStatusLabel(updatedRoom.status);
    setSuccessMessage(
      targetRoom?.status === "cleaning" && updatedRoom.status === "available"
        ? `Room ${updatedRoom.room_number} cleaning completed and marked ${statusLabel}.`
        : `Room ${updatedRoom.room_number} status updated to ${statusLabel}.`
    );
    return updatedRoom;
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 409) {
        try {
          await reloadRooms();
        } catch {
          // Preserve conflict message below even if background reload fails
        }
        setErrorMessage(
          err.message ||
            "Room status update blocked by an active checked-in or upcoming confirmed booking."
        );
        return null;
      }
      if (err.status === 403) {
        setErrorMessage(err.message || "You do not have permission to update this room.");
        return null;
      }
      setErrorMessage(err.message || "Unable to update room status.");
      return null;
    }

    setErrorMessage(
      err instanceof Error && err.message ? err.message : "Unable to update room status."
    );
    return null;
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setBusyRoomId(null);
  }
}

export interface BookingLifecycleMutationInput {
  bookingId: number;
  action: BookingLifecycleActionKind;
  scope: OperationsRoleScope;
  booking: StaffBooking | null;
  bookings?: readonly StaffBooking[];
  busyBookingId: number | null;
  inFlightRef?: { current: number | null };
  setBusyBookingId: (bookingId: number | null) => void;
  setSuccessMessage: (message: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  reloadData: () => void | Promise<void>;
  onBookingUpdated?: (booking: StaffBooking) => void;
}

/**
 * Execute a role-scoped booking check-in or check-out transition without optimistic local state
 * mutation, preventing same-tick duplicate submissions via inFlightRef and refreshing booking,
 * KPI/count, room, and owner branch-comparison data after success or 409 conflicts.
 */
export async function executeBookingLifecycleAction(
  input: BookingLifecycleMutationInput
): Promise<StaffBooking | null> {
  const {
    bookingId,
    action,
    scope,
    booking,
    bookings = [],
    busyBookingId,
    inFlightRef,
    setBusyBookingId,
    setSuccessMessage,
    setErrorMessage,
    reloadData,
    onBookingUpdated,
  } = input;

  if (busyBookingId !== null || (inFlightRef !== undefined && inFlightRef.current !== null)) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    setSuccessMessage(null);
    setErrorMessage(
      "Your account does not have an authorized branch scope to perform check-in or check-out."
    );
    return null;
  }

  const targetBooking =
    booking && booking.id === bookingId
      ? booking
      : bookings.find((item) => item.id === bookingId) ?? null;

  if (!targetBooking) {
    setSuccessMessage(null);
    setErrorMessage("Select a valid reservation before performing check-in or check-out.");
    return null;
  }

  if (scope.isBranchManager && targetBooking.branch_id !== scope.effectiveBranchId) {
    setSuccessMessage(null);
    setErrorMessage("Branch managers can only manage bookings in their assigned branch.");
    return null;
  }

  const blockReason =
    action === "check_in"
      ? getCheckInBlockReason(targetBooking)
      : getCheckOutBlockReason(targetBooking);
  if (blockReason) {
    setSuccessMessage(null);
    setErrorMessage(blockReason);
    return null;
  }

  if (inFlightRef) {
    inFlightRef.current = bookingId;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setBusyBookingId(bookingId);

  const actionVerb = action === "check_in" ? "checked in" : "checked out";
  const fallbackError =
    action === "check_in" ? "Unable to complete booking check-in." : "Unable to complete booking check-out.";

  try {
    const updatedBooking =
      action === "check_in"
        ? await checkInBooking(bookingId)
        : await checkOutBooking(bookingId);

    try {
      await reloadData();
    } catch (reloadErr) {
      setSuccessMessage(null);
      setErrorMessage(
        reloadErr instanceof Error && reloadErr.message
          ? `Booking ${updatedBooking.booking_reference} ${actionVerb}, but refreshing live dashboard data failed: ${reloadErr.message}`
          : `Booking ${updatedBooking.booking_reference} ${actionVerb}, but refreshing live dashboard data failed.`
      );
      return updatedBooking;
    }

    onBookingUpdated?.(updatedBooking);
    const roomLabel = updatedBooking.room?.room_number?.trim()
      ? `Room ${updatedBooking.room.room_number}`
      : `Room #${updatedBooking.room_id}`;
    setSuccessMessage(
      action === "check_in"
        ? `Booking ${updatedBooking.booking_reference} checked in. ${roomLabel} is now Occupied.`
        : `Booking ${updatedBooking.booking_reference} checked out. ${roomLabel} is now Cleaning.`
    );
    return updatedBooking;
  } catch (err) {
    setSuccessMessage(null);
    if (err instanceof ApiError) {
      if (err.status === 409) {
        try {
          await reloadData();
        } catch {
          // Preserve conflict message below even if background reload fails
        }
        setErrorMessage(
          err.message ||
            (action === "check_in"
              ? "Check-in blocked by a booking or room state conflict. Authoritative data refreshed."
              : "Check-out blocked by the booking's current state. Authoritative data refreshed.")
        );
        return null;
      }
      if (err.status === 401) {
        setErrorMessage(
          err.message || "Your session has expired. Please sign in again to continue."
        );
        return null;
      }
      if (err.status === 403) {
        setErrorMessage(
          err.message || "You do not have permission to perform this action on the selected booking."
        );
        return null;
      }
      if (err.status === 404) {
        setErrorMessage(err.message || "The selected booking could not be found.");
        return null;
      }
      setErrorMessage(err.message || fallbackError);
      return null;
    }

    setErrorMessage(err instanceof Error && err.message ? err.message : fallbackError);
    return null;
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setBusyBookingId(null);
  }
}

export interface BookingExtensionMutationInput {
  bookingId: number;
  payload: ExtendBookingPayload;
  scope: OperationsRoleScope;
  booking: StaffBooking | null;
  bookings?: readonly StaffBooking[];
  busyBookingId: number | null;
  inFlightRef?: { current: number | null };
  setBusyBookingId: (bookingId: number | null) => void;
  setSuccessMessage: (message: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  reloadData: () => void | Promise<void>;
  onBookingUpdated?: (booking: StaffBooking) => void;
  onFinancialSummary?: (summary: BookingFinancialSummary | null) => void;
}

/**
 * Execute a role-scoped stay extension for a checked_in booking without optimistic local state
 * mutation, sharing the synchronous inFlightRef mutation lock with check-in/check-out and
 * refreshing booking, KPI/count, room, and owner branch-comparison data after success or 409 conflicts.
 */
export async function executeBookingExtension(
  input: BookingExtensionMutationInput
): Promise<ExtendBookingResponse | null> {
  const {
    bookingId,
    payload,
    scope,
    booking,
    bookings = [],
    busyBookingId,
    inFlightRef,
    setBusyBookingId,
    setSuccessMessage,
    setErrorMessage,
    reloadData,
    onBookingUpdated,
    onFinancialSummary,
  } = input;

  if (busyBookingId !== null || (inFlightRef !== undefined && inFlightRef.current !== null)) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    setSuccessMessage(null);
    setErrorMessage("Your account does not have an authorized branch scope to extend stays.");
    return null;
  }

  const targetBooking =
    booking && booking.id === bookingId
      ? booking
      : bookings.find((item) => item.id === bookingId) ?? null;

  if (!targetBooking) {
    setSuccessMessage(null);
    setErrorMessage("Select a valid checked-in reservation before extending the stay.");
    return null;
  }

  if (scope.isBranchManager && targetBooking.branch_id !== scope.effectiveBranchId) {
    setSuccessMessage(null);
    setErrorMessage("Branch managers can only extend bookings in their assigned branch.");
    return null;
  }

  const validation = validateBookingExtension(targetBooking, payload);
  if (!validation.valid) {
    setSuccessMessage(null);
    setErrorMessage(validation.error ?? "Invalid stay extension request.");
    return null;
  }

  if (inFlightRef) {
    inFlightRef.current = bookingId;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setBusyBookingId(bookingId);

  const fallbackError = "Unable to extend reservation stay.";

  try {
    const response = await extendBooking(bookingId, payload);

    try {
      await reloadData();
    } catch (reloadErr) {
      setSuccessMessage(null);
      setErrorMessage(
        reloadErr instanceof Error && reloadErr.message
          ? `Booking ${response.booking.booking_reference} extended on the server, but refreshing live dashboard data failed: ${reloadErr.message}`
          : `Booking ${response.booking.booking_reference} extended on the server, but refreshing live dashboard data failed.`
      );
      return response;
    }

    onBookingUpdated?.(response.booking);
    onFinancialSummary?.(response.financial_summary);
    const updatedCheckOut = formatBookingDateTime(response.booking.check_out_at);
    setSuccessMessage(
      `Booking ${response.booking.booking_reference} stay extended. Updated check-out: ${updatedCheckOut}.`
    );
    return response;
  } catch (err) {
    setSuccessMessage(null);
    if (err instanceof ApiError) {
      if (err.status === 409) {
        try {
          await reloadData();
        } catch {
          // Preserve conflict message below even if background reload fails
        }
        setErrorMessage(
          err.message ||
            "Stay extension blocked by an overlapping booking or room conflict. Authoritative data refreshed."
        );
        return null;
      }
      if (err.status === 400) {
        setErrorMessage(err.message || "Invalid booking extension details.");
        return null;
      }
      if (err.status === 401) {
        setErrorMessage(
          err.message || "Your session has expired. Please sign in again to continue."
        );
        return null;
      }
      if (err.status === 403) {
        setErrorMessage(
          err.message || "You do not have permission to extend the selected booking."
        );
        return null;
      }
      if (err.status === 404) {
        setErrorMessage(err.message || "The selected booking could not be found.");
        return null;
      }
      setErrorMessage(err.message || fallbackError);
      return null;
    }

    setErrorMessage(err instanceof Error && err.message ? err.message : fallbackError);
    return null;
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setBusyBookingId(null);
  }
}

/**
 * Sync the selected booking snapshot against freshly loaded booking and room server data
 * without mutating the source objects.
 */
export function resolveSelectedBookingWithLiveData(
  selectedBooking: StaffBooking | null,
  bookings: readonly StaffBooking[] | null | undefined,
  rooms: readonly StaffRoom[] | null | undefined
): StaffBooking | null {
  if (!selectedBooking) {
    return null;
  }
  const refreshedBooking =
    bookings?.find((item) => item.id === selectedBooking.id) ?? selectedBooking;
  const refreshedRoom = rooms?.find((room) => room.id === refreshedBooking.room_id);
  if (
    refreshedRoom &&
    refreshedBooking.room &&
    refreshedBooking.room.status !== refreshedRoom.status
  ) {
    return {
      ...refreshedBooking,
      room: {
        ...refreshedBooking.room,
        status: refreshedRoom.status,
      },
    };
  }
  return refreshedBooking;
}

/**
 * Load booking payment history & authoritative balance for an authorized booking scope,
 * rejecting cross-branch manager reads and mismatched booking payloads cleanly.
 */
export async function loadAuthorizedBookingPayments(options: {
  booking: StaffBooking | null;
  scope: OperationsRoleScope;
  signal?: AbortSignal;
}): Promise<BookingPaymentsResponse | null> {
  const { booking, scope, signal } = options;
  if (!booking || typeof booking.id !== "number" || !Number.isSafeInteger(booking.id) || booking.id < 1) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    throw new Error("Your account does not have an authorized branch scope to load booking payments.");
  }

  if (scope.isBranchManager && booking.branch_id !== scope.effectiveBranchId) {
    throw new Error("Branch managers can only inspect payments in their assigned branch.");
  }

  const response = await fetchBookingPayments(booking.id, signal);
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }
  if (response.booking_id !== booking.id) {
    throw new Error("Payment response did not match the selected reservation.");
  }
  return response;
}

async function handlePaymentMutationError(
  err: unknown,
  fallbackError: string,
  conflictFallback: string,
  reloadData: () => void | Promise<void>,
  setErrorMessage: (message: string | null) => void
): Promise<null> {
  if (err instanceof ApiError) {
    if (err.status === 409) {
      try {
        await reloadData();
      } catch {
        // Preserve authoritative conflict message even if background reload fails
      }
      setErrorMessage(err.message || conflictFallback);
      return null;
    }
    if (err.status === 400) {
      setErrorMessage(err.message || fallbackError);
      return null;
    }
    if (err.status === 401) {
      setErrorMessage(
        err.message || "Your session has expired. Please sign in again to continue."
      );
      return null;
    }
    if (err.status === 403) {
      setErrorMessage(
        err.message || "You do not have permission to manage payments for this booking."
      );
      return null;
    }
    if (err.status === 404) {
      setErrorMessage(err.message || "Selected booking or payment record could not be found.");
      return null;
    }
    setErrorMessage(err.message || fallbackError);
    return null;
  }

  setErrorMessage(err instanceof Error && err.message ? err.message : fallbackError);
  return null;
}

export interface RecordPaymentMutationInput {
  bookingId: number;
  payload: CreatePaymentPayload;
  scope: OperationsRoleScope;
  booking: StaffBooking | null;
  bookings?: readonly StaffBooking[];
  financialSummary?: BookingPaymentsResponse | BookingFinancialSummary | null;
  busyBookingId: number | null;
  busyPaymentId?: number | null;
  inFlightRef?: { current: number | null };
  setBusyBookingId: (bookingId: number | null) => void;
  setBusyPaymentId?: (paymentId: number | null) => void;
  setSuccessMessage: (message: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  reloadData: () => void | Promise<void>;
  onPaymentCompleted?: (payment: PaymentRecord) => void;
}

/**
 * Record a partial or full desk payment for a booking without optimistic balance updates,
 * sharing the synchronous inFlightRef mutation lock with lifecycle and refund actions.
 */
export async function executeRecordPayment(
  input: RecordPaymentMutationInput
): Promise<PaymentRecord | null> {
  const {
    bookingId,
    payload,
    scope,
    booking,
    bookings = [],
    financialSummary = null,
    busyBookingId,
    busyPaymentId = null,
    inFlightRef,
    setBusyBookingId,
    setBusyPaymentId,
    setSuccessMessage,
    setErrorMessage,
    reloadData,
    onPaymentCompleted,
  } = input;

  if (
    busyBookingId !== null ||
    busyPaymentId !== null ||
    (inFlightRef !== undefined && inFlightRef.current !== null)
  ) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    setSuccessMessage(null);
    setErrorMessage("Your account does not have an authorized branch scope to record payments.");
    return null;
  }

  const targetBooking =
    booking && booking.id === bookingId
      ? booking
      : bookings.find((item) => item.id === bookingId) ?? null;

  if (!targetBooking) {
    setSuccessMessage(null);
    setErrorMessage("Select a valid reservation before recording a payment.");
    return null;
  }

  if (scope.isBranchManager && targetBooking.branch_id !== scope.effectiveBranchId) {
    setSuccessMessage(null);
    setErrorMessage("Branch managers can only record payments for bookings in their assigned branch.");
    return null;
  }

  const validation = validatePaymentCreationInput({
    booking: targetBooking,
    financialSummary,
    amountInput: payload?.amount,
    paymentMethod: payload?.payment_method,
    status: payload?.status ?? "completed",
    transactionReference: payload?.transaction_reference ?? null,
    notes: payload?.notes ?? null,
  });

  if (!validation.valid || !validation.payload) {
    setSuccessMessage(null);
    setErrorMessage(validation.error ?? "Invalid payment details.");
    return null;
  }

  if (inFlightRef) {
    inFlightRef.current = bookingId;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setBusyBookingId(bookingId);

  try {
    const createdPayment = await createPayment(validation.payload);

    try {
      await reloadData();
    } catch (reloadErr) {
      setSuccessMessage(null);
      setErrorMessage(
        reloadErr instanceof Error && reloadErr.message
          ? `Payment #${createdPayment.id} was created on the server, but refreshing live payment data failed: ${reloadErr.message}`
          : `Payment #${createdPayment.id} was created on the server, but refreshing live payment data failed.`
      );
      return createdPayment;
    }

    onPaymentCompleted?.(createdPayment);
    const methodLabel = getPaymentMethodLabel(createdPayment.payment_method);
    const statusLabel = getPaymentStatusLabel(createdPayment.status);
    setSuccessMessage(
      `Payment #${createdPayment.id} (${formatInr(createdPayment.amount)} · ${methodLabel}) recorded as ${statusLabel}.`
    );
    return createdPayment;
  } catch (err) {
    setSuccessMessage(null);
    return handlePaymentMutationError(
      err,
      "Unable to record payment.",
      "Payment could not be recorded due to a balance or transaction conflict. Authoritative data refreshed.",
      reloadData,
      setErrorMessage
    );
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setBusyPaymentId?.(null);
    setBusyBookingId(null);
  }
}

export interface UpdatePaymentStatusMutationInput {
  paymentId: number;
  payload: UpdatePaymentStatusPayload;
  scope: OperationsRoleScope;
  booking: StaffBooking | null;
  bookings?: readonly StaffBooking[];
  bookingPayments?: BookingPaymentsResponse | null;
  busyBookingId: number | null;
  busyPaymentId?: number | null;
  inFlightRef?: { current: number | null };
  setBusyBookingId: (bookingId: number | null) => void;
  setBusyPaymentId?: (paymentId: number | null) => void;
  setSuccessMessage: (message: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  reloadData: () => void | Promise<void>;
  onPaymentUpdated?: (payment: PaymentRecord) => void;
}

/**
 * Transition a pending payment to completed or failed under the shared synchronous lock
 * without optimistic mutation, refreshing booking payments, KPI summary, and owner branch metrics.
 */
export async function executeUpdatePaymentStatus(
  input: UpdatePaymentStatusMutationInput
): Promise<PaymentRecord | null> {
  const {
    paymentId,
    payload,
    scope,
    booking,
    bookings = [],
    bookingPayments = null,
    busyBookingId,
    busyPaymentId = null,
    inFlightRef,
    setBusyBookingId,
    setBusyPaymentId,
    setSuccessMessage,
    setErrorMessage,
    reloadData,
    onPaymentUpdated,
  } = input;

  if (
    busyBookingId !== null ||
    busyPaymentId !== null ||
    (inFlightRef !== undefined && inFlightRef.current !== null)
  ) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    setSuccessMessage(null);
    setErrorMessage("Your account does not have an authorized branch scope to update payments.");
    return null;
  }

  if (!booking || typeof booking.id !== "number" || booking.id < 1) {
    const matchedFromList =
      bookingPayments && bookingPayments.booking_id
        ? bookings.find((item) => item.id === bookingPayments.booking_id) ?? null
        : null;
    if (!matchedFromList) {
      setSuccessMessage(null);
      setErrorMessage("Select a valid reservation before updating payment status.");
      return null;
    }
  }

  const targetBooking = booking!;
  if (scope.isBranchManager && targetBooking.branch_id !== scope.effectiveBranchId) {
    setSuccessMessage(null);
    setErrorMessage("Branch managers can only update payments in their assigned branch.");
    return null;
  }

  if (payload?.status !== "completed" && payload?.status !== "failed") {
    setSuccessMessage(null);
    setErrorMessage("Pending payments can only transition to Completed or Failed.");
    return null;
  }

  if (bookingPayments && bookingPayments.booking_id !== targetBooking.id) {
    setSuccessMessage(null);
    setErrorMessage("Loaded payment ledger does not match the selected reservation.");
    return null;
  }

  const targetPayment =
    bookingPayments?.payments.find((item) => item.id === paymentId) ?? null;

  if (bookingPayments && !targetPayment) {
    setSuccessMessage(null);
    setErrorMessage("Selected payment was not found on this booking.");
    return null;
  }

  if (targetPayment) {
    if (scope.isBranchManager && targetPayment.branch_id !== scope.effectiveBranchId) {
      setSuccessMessage(null);
      setErrorMessage("Branch managers can only update payments in their assigned branch.");
      return null;
    }
    if (payload.status === "completed") {
      const blockReason = getCompletePendingPaymentBlockReason(
        targetPayment,
        targetBooking,
        bookingPayments?.outstanding_balance
      );
      if (blockReason) {
        setSuccessMessage(null);
        setErrorMessage(blockReason);
        return null;
      }
    } else if (!canFailPendingPayment(targetPayment)) {
      setSuccessMessage(null);
      setErrorMessage("Only pending payments can be marked as failed.");
      return null;
    }
  }

  if (inFlightRef) {
    inFlightRef.current = targetBooking.id;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setBusyBookingId(targetBooking.id);
  setBusyPaymentId?.(paymentId);

  try {
    const updatedPayment = await updatePaymentStatus(paymentId, payload);

    try {
      await reloadData();
    } catch (reloadErr) {
      setSuccessMessage(null);
      setErrorMessage(
        reloadErr instanceof Error && reloadErr.message
          ? `Payment #${updatedPayment.id} updated on the server, but refreshing live payment data failed: ${reloadErr.message}`
          : `Payment #${updatedPayment.id} updated on the server, but refreshing live payment data failed.`
      );
      return updatedPayment;
    }

    onPaymentUpdated?.(updatedPayment);
    setSuccessMessage(
      `Payment #${updatedPayment.id} marked ${getPaymentStatusLabel(updatedPayment.status)}.`
    );
    return updatedPayment;
  } catch (err) {
    setSuccessMessage(null);
    return handlePaymentMutationError(
      err,
      "Unable to update payment status.",
      "Payment status update conflicted with current balance or booking status. Authoritative data refreshed.",
      reloadData,
      setErrorMessage
    );
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setBusyPaymentId?.(null);
    setBusyBookingId(null);
  }
}

export interface RefundPaymentMutationInput {
  paymentId: number;
  payload: RefundPaymentPayload;
  scope: OperationsRoleScope;
  booking: StaffBooking | null;
  bookings?: readonly StaffBooking[];
  bookingPayments?: BookingPaymentsResponse | null;
  busyBookingId: number | null;
  busyPaymentId?: number | null;
  inFlightRef?: { current: number | null };
  setBusyBookingId: (bookingId: number | null) => void;
  setBusyPaymentId?: (paymentId: number | null) => void;
  setSuccessMessage: (message: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  reloadData: () => void | Promise<void>;
  onPaymentRefunded?: (payment: PaymentRecord) => void;
}

/**
 * Issue a partial or full refund for an eligible payment under the shared synchronous lock
 * without optimistic updates, refreshing authoritative booking payments, KPI summary, and branch comparison.
 */
export async function executeRefundPayment(
  input: RefundPaymentMutationInput
): Promise<PaymentRecord | null> {
  const {
    paymentId,
    payload,
    scope,
    booking,
    bookings = [],
    bookingPayments = null,
    busyBookingId,
    busyPaymentId = null,
    inFlightRef,
    setBusyBookingId,
    setBusyPaymentId,
    setSuccessMessage,
    setErrorMessage,
    reloadData,
    onPaymentRefunded,
  } = input;

  if (
    busyBookingId !== null ||
    busyPaymentId !== null ||
    (inFlightRef !== undefined && inFlightRef.current !== null)
  ) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    setSuccessMessage(null);
    setErrorMessage("Your account does not have an authorized branch scope to issue refunds.");
    return null;
  }

  const targetBooking =
    booking ??
    (bookingPayments ? bookings.find((item) => item.id === bookingPayments.booking_id) ?? null : null);

  if (!targetBooking || typeof targetBooking.id !== "number" || targetBooking.id < 1) {
    setSuccessMessage(null);
    setErrorMessage("Select a valid reservation before processing a refund.");
    return null;
  }

  if (scope.isBranchManager && targetBooking.branch_id !== scope.effectiveBranchId) {
    setSuccessMessage(null);
    setErrorMessage("Branch managers can only issue refunds in their assigned branch.");
    return null;
  }

  if (bookingPayments && bookingPayments.booking_id !== targetBooking.id) {
    setSuccessMessage(null);
    setErrorMessage("Loaded payment ledger does not match the selected reservation.");
    return null;
  }

  const targetPayment =
    bookingPayments?.payments.find((item) => item.id === paymentId) ?? null;

  if (bookingPayments && !targetPayment) {
    setSuccessMessage(null);
    setErrorMessage("Selected payment was not found on this booking.");
    return null;
  }

  let validatedPayload: RefundPaymentPayload;
  if (targetPayment) {
    if (scope.isBranchManager && targetPayment.branch_id !== scope.effectiveBranchId) {
      setSuccessMessage(null);
      setErrorMessage("Branch managers can only issue refunds in their assigned branch.");
      return null;
    }
    const refundValidation = validatePaymentRefundInput({
      payment: targetPayment,
      refundAmountInput: payload?.refund_amount,
      refundReason: payload?.refund_reason,
    });
    if (!refundValidation.valid || !refundValidation.payload) {
      setSuccessMessage(null);
      setErrorMessage(refundValidation.error ?? "Invalid refund details.");
      return null;
    }
    validatedPayload = refundValidation.payload;
  } else {
    const parsedAmount = parseInrInputToPaise(payload?.refund_amount, "Refund amount");
    if (parsedAmount.paise === null || parsedAmount.amount === null) {
      setSuccessMessage(null);
      setErrorMessage(parsedAmount.error ?? "Invalid refund amount.");
      return null;
    }
    const reasonCheck = validateRefundReason(payload?.refund_reason, { allowBlankAsOmitted: true });
    if (!reasonCheck.valid) {
      setSuccessMessage(null);
      setErrorMessage(reasonCheck.error ?? "Invalid refund reason.");
      return null;
    }
    validatedPayload = {
      refund_amount: parsedAmount.amount,
      ...(reasonCheck.value !== undefined ? { refund_reason: reasonCheck.value } : {}),
    };
  }

  if (inFlightRef) {
    inFlightRef.current = targetBooking.id;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setBusyBookingId(targetBooking.id);
  setBusyPaymentId?.(paymentId);

  try {
    const refundedPayment = await refundPayment(paymentId, validatedPayload);

    try {
      await reloadData();
    } catch (reloadErr) {
      setSuccessMessage(null);
      setErrorMessage(
        reloadErr instanceof Error && reloadErr.message
          ? `Refund for Payment #${refundedPayment.id} processed on the server, but refreshing live payment data failed: ${reloadErr.message}`
          : `Refund for Payment #${refundedPayment.id} processed on the server, but refreshing live payment data failed.`
      );
      return refundedPayment;
    }

    onPaymentRefunded?.(refundedPayment);
    setSuccessMessage(
      `Refund of ${formatInr(validatedPayload.refund_amount)} processed on Payment #${refundedPayment.id} (${getPaymentStatusLabel(
        refundedPayment.status
      )}).`
    );
    return refundedPayment;
  } catch (err) {
    setSuccessMessage(null);
    return handlePaymentMutationError(
      err,
      "Unable to process refund.",
      "Refund blocked by remaining refundable balance or payment status conflict. Authoritative data refreshed.",
      reloadData,
      setErrorMessage
    );
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setBusyPaymentId?.(null);
    setBusyBookingId(null);
  }
}

export interface OperationsDashboardViewProps {
  user: AuthUser | null;
  scope: OperationsRoleScope;
  branches: readonly PublicBranch[];
  branchesLoading: boolean;
  branchesError: string | null;
  onRetryBranches: () => void;
  selectedBranchId: number | null;
  onBranchChange: (branchId: number | null) => void;
  kpiItems: readonly OperationsKpiItem[];
  kpisLoading: boolean;
  kpiWarning: string | null;
  comparisonRows: readonly BranchComparisonRow[];
  comparisonLoading: boolean;
  comparisonError: string | null;
  comparisonWarning: string | null;
  onRetryComparison: () => void;
  rooms: readonly StaffRoom[];
  roomSummary: RoomStatusSummary | null;
  roomsLoading: boolean;
  roomsError: string | null;
  onRetryRooms: () => void;
  busyRoomId: number | null;
  roomStatusSuccess: string | null;
  roomStatusError: string | null;
  onUpdateRoomStatus: (
    roomId: number,
    targetStatus: ManualRoomStatusTarget,
    notes?: string | null
  ) => void | Promise<void>;
  onDismissRoomStatusSuccess: () => void;
  onDismissRoomStatusError: () => void;
  filters: BookingFilterState;
  onFiltersChange: (next: BookingFilterState) => void;
  onResetFilters: () => void;
  onRefreshBookings: () => void;
  dateRangeError: string | null;
  bookingsData: BookingsListResponse | null;
  bookingsLoading: boolean;
  bookingsError: string | null;
  onRetryBookings: () => void;
  onPageChange: (page: number) => void;
  selectedBooking?: StaffBooking | null;
  onSelectBooking?: (booking: StaffBooking) => void;
  onClearSelectedBooking?: () => void;
  busyBookingId?: number | null;
  lifecycleSuccess?: string | null;
  lifecycleError?: string | null;
  onCheckInBooking?: (bookingId: number) => void | Promise<void>;
  onCheckOutBooking?: (bookingId: number) => void | Promise<void>;
  onExtendBooking?: (bookingId: number, payload: ExtendBookingPayload) => void | Promise<void>;
  extensionFinancialSummary?: BookingFinancialSummary | null;
  onDismissExtensionFinancialSummary?: () => void;
  onDismissLifecycleSuccess?: () => void;
  onDismissLifecycleError?: () => void;
  bookingPayments?: BookingPaymentsResponse | null;
  bookingPaymentsLoading?: boolean;
  bookingPaymentsError?: string | null;
  onRetryBookingPayments?: () => void;
  busyPaymentId?: number | null;
  paymentSuccess?: string | null;
  paymentError?: string | null;
  onCreatePayment?: (payload: CreatePaymentPayload) => void | Promise<void>;
  onUpdatePaymentStatus?: (
    paymentId: number,
    payload: UpdatePaymentStatusPayload
  ) => void | Promise<void>;
  onRefundPayment?: (paymentId: number, payload: RefundPaymentPayload) => void | Promise<void>;
  onDismissPaymentSuccess?: () => void;
  onDismissPaymentError?: () => void;
  onRefreshDashboard: () => void;
  refreshingAny: boolean;
}

export function OperationsDashboardView({
  user,
  scope,
  branches,
  branchesLoading,
  branchesError,
  onRetryBranches,
  selectedBranchId,
  onBranchChange,
  kpiItems,
  kpisLoading,
  kpiWarning,
  comparisonRows,
  comparisonLoading,
  comparisonError,
  comparisonWarning,
  onRetryComparison,
  rooms,
  roomSummary,
  roomsLoading,
  roomsError,
  onRetryRooms,
  busyRoomId,
  roomStatusSuccess,
  roomStatusError,
  onUpdateRoomStatus,
  onDismissRoomStatusSuccess,
  onDismissRoomStatusError,
  filters,
  onFiltersChange,
  onResetFilters,
  onRefreshBookings,
  dateRangeError,
  bookingsData,
  bookingsLoading,
  bookingsError,
  onRetryBookings,
  onPageChange,
  selectedBooking = null,
  onSelectBooking,
  onClearSelectedBooking,
  busyBookingId = null,
  lifecycleSuccess = null,
  lifecycleError = null,
  onCheckInBooking,
  onCheckOutBooking,
  onExtendBooking,
  extensionFinancialSummary = null,
  onDismissExtensionFinancialSummary,
  onDismissLifecycleSuccess,
  onDismissLifecycleError,
  bookingPayments = null,
  bookingPaymentsLoading = false,
  bookingPaymentsError = null,
  onRetryBookingPayments,
  busyPaymentId = null,
  paymentSuccess = null,
  paymentError = null,
  onCreatePayment,
  onUpdatePaymentStatus,
  onRefundPayment,
  onDismissPaymentSuccess,
  onDismissPaymentError,
  onRefreshDashboard,
  refreshingAny,
}: OperationsDashboardViewProps) {
  const selectedBranch = useMemo(
    () => branches.find((branch) => branch.id === scope.effectiveBranchId) ?? null,
    [branches, scope.effectiveBranchId]
  );

  const roleBadgeLabel = scope.isOwner
    ? selectedBranch
      ? `Owner · ${selectedBranch.name}`
      : "Owner · All Active Branches"
    : `Branch Manager${user?.branch ? ` · ${user.branch.name}` : ""}`;

  const filtersActive = hasActiveBookingFilters(filters);
  const lifecycleRefreshIssue =
    lifecycleSuccess && (bookingsError || roomsError)
      ? bookingsError
        ? `Booking updated, but refreshing bookings failed: ${bookingsError}`
        : `Booking updated, but refreshing live room data failed: ${roomsError}`
      : null;
  const displayedLifecycleSuccess = lifecycleRefreshIssue ? null : lifecycleSuccess;
  const displayedLifecycleError = lifecycleError ?? lifecycleRefreshIssue;

  const paymentRefreshIssue =
    paymentSuccess && bookingPaymentsError
      ? `Payment action succeeded on the server, but refreshing booking payments failed: ${bookingPaymentsError}`
      : null;
  const displayedPaymentSuccess = paymentRefreshIssue ? null : paymentSuccess;
  const displayedPaymentError = paymentError ?? paymentRefreshIssue;

  return (
    <section className="section">
      <div className="container">
        <header className="page-header">
          <div className="page-header-row">
            <div>
              <span className="eyebrow">Operations Dashboard</span>
              <h1>Front-Desk &amp; Branch Operations</h1>
              <p className="page-subtitle">
                Live operational room readiness, payment collections recorded today, and booking
                ledger in property time (Asia/Kolkata).
              </p>
            </div>

            <div className="ops-inline-badges">
              {user ? <span className="badge badge-gold">{roleBadgeLabel}</span> : null}
              <Button
                variant="secondary"
                size="sm"
                onClick={onRefreshDashboard}
                disabled={scope.missingAssignedBranch || refreshingAny}
              >
                <RefreshCw size={15} aria-hidden="true" />
                {refreshingAny ? "Refreshing..." : "Refresh Dashboard"}
              </Button>
              <ButtonLink to="/manage/rooms" variant="primary" size="sm">
                Manage Rooms
              </ButtonLink>
            </div>
          </div>
        </header>

        {scope.missingAssignedBranch ? (
          <ErrorState
            title="Assigned branch is missing"
            message="Your branch-manager account does not have an assigned branch_id. Ask a HotelHGrand Owner to assign your branch before accessing branch operations."
          />
        ) : !scope.isOwner && !scope.isBranchManager ? (
          <ErrorState
            title="Operations access unavailable"
            message="Your current account role does not have access to the operations dashboard."
          />
        ) : (
          <div className="ops-dashboard-stack">
            {scope.canSelectBranch ? (
              <div className="branch-context-banner" role="region" aria-label="Property scope selector">
                <div className="branch-context-meta">
                  <Building2 size={18} aria-hidden="true" />
                  <span>
                    {selectedBranch ? (
                      <>
                        Viewing <strong>{selectedBranch.name}</strong> ({selectedBranch.code} ·{" "}
                        {selectedBranch.city})
                      </>
                    ) : (
                      <>
                        Viewing <strong>All Active Branches</strong> ({branches.length} active{" "}
                        {branches.length === 1 ? "property" : "properties"})
                      </>
                    )}
                  </span>
                </div>

                <div className="ops-inline-badges">
                  <label className="field-label" htmlFor="ops-owner-branch-filter">
                    Property scope
                  </label>
                  <select
                    id="ops-owner-branch-filter"
                    className="select"
                    style={{ width: "auto", minWidth: "230px" }}
                    value={selectedBranchId ?? ""}
                    disabled={branchesLoading && branches.length === 0}
                    onChange={(event) => {
                      const raw = event.target.value;
                      if (!raw) {
                        onBranchChange(null);
                        return;
                      }
                      const parsed = Number(raw);
                      onBranchChange(Number.isInteger(parsed) && parsed >= 1 ? parsed : null);
                    }}
                  >
                    <option value="">All Active Branches</option>
                    {branches.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.name} ({branch.code} · {branch.city})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div className="branch-context-banner" role="region" aria-label="Assigned property">
                <div className="branch-context-meta">
                  <Building2 size={18} aria-hidden="true" />
                  <span>
                    Assigned property:{" "}
                    <strong>
                      {user?.branch ? `${user.branch.name} (${user.branch.code})` : `Branch #${scope.effectiveBranchId}`}
                    </strong>
                    {user?.branch?.city ? ` · ${user.branch.city}` : ""}
                  </span>
                </div>
                <span className="badge badge-navy">Branch-Scoped View</span>
              </div>
            )}

            {scope.isOwner && branchesError ? (
              <div className="avail-banner avail-banner-warning" role="alert">
                <div className="avail-banner-title">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>Unable to refresh active branch list</span>
                </div>
                <div className="ops-inline-badges">
                  <span>{branchesError}</span>
                  <Button variant="secondary" size="sm" onClick={onRetryBranches}>
                    Retry branches
                  </Button>
                </div>
              </div>
            ) : null}

            {/* KPI Summary */}
            <section aria-label="Operational KPIs">
              {kpiWarning ? (
                <div
                  className="avail-banner avail-banner-warning"
                  role="status"
                  style={{ marginBottom: "var(--space-3)" }}
                >
                  <div className="avail-banner-title">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>Some live metrics are unavailable</span>
                  </div>
                  <span>{kpiWarning} Unavailable metrics display “—”.</span>
                </div>
              ) : null}

              {kpisLoading ? (
                <section className="ops-section-card">
                  <div className="ops-state-slot">
                    <LoadingState label="Loading operational KPIs..." />
                  </div>
                </section>
              ) : (
                <OperationsKpiGrid
                  items={kpiItems}
                  columns={scope.isOwner ? 3 : 4}
                  ariaLabel={
                    scope.isOwner
                      ? "Owner portfolio operational metrics"
                      : "Branch manager operational metrics"
                  }
                />
              )}
            </section>

            {/* Owner Portfolio Comparison */}
            {scope.isOwner ? (
              <>
                {comparisonWarning ? (
                  <div className="avail-banner avail-banner-warning" role="status">
                    <div className="avail-banner-title">
                      <AlertTriangle size={16} aria-hidden="true" />
                      <span>Portfolio room comparison is partially unavailable</span>
                    </div>
                    <div className="ops-inline-badges">
                      <span>{comparisonWarning} Unavailable branch metrics display “—”.</span>
                      <Button variant="secondary" size="sm" onClick={onRetryComparison}>
                        Retry comparison
                      </Button>
                    </div>
                  </div>
                ) : null}
                <BranchComparisonTable
                  rows={comparisonRows}
                  selectedBranchId={scope.effectiveBranchId}
                  onSelectBranch={(branchId) =>
                    onBranchChange(selectedBranchId === branchId ? null : branchId)
                  }
                  loading={comparisonLoading}
                  error={comparisonError}
                  onRetry={onRetryComparison}
                />
              </>
            ) : null}

            {/* Live Physical Room Readiness */}
            {roomsError && !roomSummary ? (
              <section className="ops-section-card">
                <div className="ops-state-slot">
                  <ErrorState
                    title="Unable to load room operational status"
                    message={roomsError}
                    onRetry={onRetryRooms}
                  />
                </div>
              </section>
            ) : roomsLoading && !roomSummary ? (
              <section className="ops-section-card">
                <div className="ops-state-slot">
                  <LoadingState label="Loading live room readiness..." />
                </div>
              </section>
            ) : roomSummary ? (
              <RoomStatusStrip
                summary={roomSummary}
                action={
                  <ButtonLink to="/manage/rooms" variant="secondary" size="sm">
                    Open Room Inventory
                  </ButtonLink>
                }
              />
            ) : null}

            {/* Room Status & Housekeeping Actions */}
            <RoomStatusActionsPanel
              rooms={rooms}
              loading={roomsLoading && rooms.length === 0}
              error={rooms.length === 0 ? roomsError : null}
              busyRoomId={busyRoomId}
              onUpdateStatus={onUpdateRoomStatus}
              onRetry={onRetryRooms}
              successMessage={roomsError ? null : roomStatusSuccess}
              errorMessage={
                roomStatusError ??
                (rooms.length > 0 && roomsError
                  ? `Unable to refresh live room data: ${roomsError}`
                  : null)
              }
              onDismissSuccess={onDismissRoomStatusSuccess}
              onDismissError={onDismissRoomStatusError}
            />

            {/* Bookings Filters + Table */}
            <BookingOverviewFilters
              value={filters}
              onChange={onFiltersChange}
              onReset={onResetFilters}
              onRefresh={onRefreshBookings}
              refreshing={bookingsLoading}
            />

            {dateRangeError ? (
              <div className="filter-alert-banner" role="alert">
                <div className="avail-banner-title">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>Invalid check-in date filter</span>
                </div>
                <span>{dateRangeError}</span>
              </div>
            ) : null}

            <BookingOverviewTable
              bookings={bookingsData?.bookings ?? []}
              pagination={bookingsData?.pagination ?? null}
              loading={!dateRangeError && bookingsLoading}
              error={dateRangeError ? null : bookingsError}
              onRetry={onRetryBookings}
              onPageChange={onPageChange}
              selectedBookingId={selectedBooking?.id ?? null}
              onSelectBooking={onSelectBooking}
              hasActiveFilters={filtersActive}
              onClearFilters={onResetFilters}
            />

            <BookingLifecycleActions
              booking={selectedBooking}
              busyBookingId={busyBookingId}
              onCheckIn={onCheckInBooking ?? (() => {})}
              onCheckOut={onCheckOutBooking ?? (() => {})}
              onExtend={onExtendBooking}
              extensionFinancialSummary={extensionFinancialSummary}
              onDismissFinancialSummary={onDismissExtensionFinancialSummary}
              successMessage={displayedLifecycleSuccess}
              errorMessage={displayedLifecycleError}
              onDismissSuccess={onDismissLifecycleSuccess}
              onDismissError={onDismissLifecycleError}
              onClose={onClearSelectedBooking}
            />

            <BookingPaymentsPanel
              booking={selectedBooking}
              bookingPayments={bookingPayments}
              loading={bookingPaymentsLoading}
              error={bookingPaymentsError}
              onRetry={onRetryBookingPayments}
              busyBookingId={busyBookingId}
              busyPaymentId={busyPaymentId}
              onCreatePayment={onCreatePayment ?? (() => {})}
              onUpdatePaymentStatus={onUpdatePaymentStatus ?? (() => {})}
              onRefundPayment={onRefundPayment ?? (() => {})}
              successMessage={displayedPaymentSuccess}
              errorMessage={displayedPaymentError}
              onDismissSuccess={onDismissPaymentSuccess}
              onDismissError={onDismissPaymentError}
            />
          </div>
        )}
      </div>
    </section>
  );
}

export function OperationsPage() {
  const { user } = useAuth();

  const [selectedBranchId, setSelectedBranchId] = useState<number | null>(null);
  const [filters, setFilters] = useState<BookingFilterState>(EMPTY_BOOKING_FILTERS);
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [dateRefreshKey, setDateRefreshKey] = useState<number>(0);
  const [busyRoomId, setBusyRoomId] = useState<number | null>(null);
  const [roomStatusSuccess, setRoomStatusSuccess] = useState<string | null>(null);
  const [roomStatusError, setRoomStatusError] = useState<string | null>(null);
  const roomMutationInFlightRef = useRef<number | null>(null);
  const [selectedBooking, setSelectedBooking] = useState<StaffBooking | null>(null);
  const [extensionFinancialSummary, setExtensionFinancialSummary] =
    useState<BookingFinancialSummary | null>(null);
  const [busyBookingId, setBusyBookingId] = useState<number | null>(null);
  const [lifecycleSuccess, setLifecycleSuccess] = useState<string | null>(null);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const lifecycleMutationInFlightRef = useRef<number | null>(null);
  const [bookingPaymentsData, setBookingPaymentsData] =
    useState<BookingPaymentsResponse | null>(null);
  const [bookingPaymentsLoading, setBookingPaymentsLoading] = useState<boolean>(false);
  const [bookingPaymentsError, setBookingPaymentsError] = useState<string | null>(null);
  const [bookingPaymentsReloadNonce, setBookingPaymentsReloadNonce] = useState<number>(0);
  const bookingPaymentsRequestIdRef = useRef<number>(0);
  const lastLoadedPaymentsBookingIdRef = useRef<number | null>(null);
  const [busyPaymentId, setBusyPaymentId] = useState<number | null>(null);
  const [paymentSuccess, setPaymentSuccess] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  const scope = useMemo(
    () => resolveOperationsScope(user, selectedBranchId),
    [user, selectedBranchId]
  );

  const canLoadDashboard =
    (scope.isOwner || scope.isBranchManager) && !scope.missingAssignedBranch;

  const propertyDateKey = useMemo(() => {
    void dateRefreshKey;
    return getPropertyCurrentDateKey();
  }, [dateRefreshKey]);

  const todayRange = useMemo(
    () =>
      propertyDateToIsoRange(propertyDateKey) ?? {
        from: `${propertyDateKey}T00:00:00+05:30`,
        to: `${propertyDateKey}T23:59:59.999999+05:30`,
      },
    [propertyDateKey]
  );

  // Debounce search text cleanly (~280ms) and reset page to 1 when applied
  useEffect(() => {
    const trimmed = filters.q.trim();
    if (trimmed === debouncedSearch) {
      return;
    }
    if (trimmed === "") {
      setDebouncedSearch("");
      setPage(1);
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [filters.q, debouncedSearch]);

  // 1. Active branches (Owner only)
  const branchesState = useAsyncData<PublicBranch[]>(
    (signal) => (canLoadDashboard && scope.isOwner ? fetchPublicBranches(signal) : Promise.resolve([])),
    [canLoadDashboard, scope.isOwner]
  );

  // 2. All-branch rooms (Owner only — stays independent of selectedBranchId)
  const allRoomsState = useAsyncData<StaffRoom[] | null>(
    (signal) =>
      canLoadDashboard && scope.isOwner ? fetchStaffRooms(undefined, signal) : Promise.resolve(null),
    [canLoadDashboard, scope.isOwner]
  );

  // 3. Scoped rooms (Branch Manager, or Owner inspecting a single branch)
  const needsScopedRoomsFetch =
    canLoadDashboard && (!scope.isOwner || scope.effectiveBranchId !== null);

  const scopedRoomsState = useAsyncData<StaffRoom[] | null>(
    (signal) =>
      needsScopedRoomsFetch
        ? fetchStaffRooms({ branch_id: scope.effectiveBranchId }, signal)
        : Promise.resolve(null),
    [needsScopedRoomsFetch, scope.effectiveBranchId]
  );

  // 4. Today's payment summary (by payment creation date in Asia/Kolkata)
  const paymentSummaryState = useAsyncData<PaymentSummaryResponse | null>(
    (signal) =>
      canLoadDashboard
        ? fetchPaymentSummary(
            {
              branch_id: scope.effectiveBranchId,
              start_date: todayRange.from,
              end_date: todayRange.to,
            },
            signal
          )
        : Promise.resolve(null),
    [canLoadDashboard, scope.effectiveBranchId, todayRange.from, todayRange.to]
  );

  // 5. Server booking counts (using pagination.total with limit: 1)
  const bookingCountsState = useAsyncData<OperationsBookingCounts | null>(
    (signal) =>
      canLoadDashboard
        ? fetchOperationsBookingCounts({
            branchId: scope.effectiveBranchId,
            todayRange,
            includeTodayCheckIns: scope.isBranchManager,
            signal,
          })
        : Promise.resolve(null),
    [
      canLoadDashboard,
      scope.effectiveBranchId,
      scope.isBranchManager,
      todayRange.from,
      todayRange.to,
    ]
  );

  // 6. Owner per-branch comparison payment/booking metrics
  const activeBranches = branchesState.data ?? EMPTY_BRANCHES;
  const branchMetricsState = useAsyncData<Record<number, BranchOperationalMetricsInput>>(
    (signal) => {
      if (!canLoadDashboard || !scope.isOwner || activeBranches.length === 0) {
        return Promise.resolve({});
      }
      return fetchOwnerBranchMetrics({
        branches: activeBranches,
        todayRange,
        signal,
      });
    },
    [canLoadDashboard, scope.isOwner, activeBranches, todayRange.from, todayRange.to]
  );

  // 7. Paginated booking overview
  const dateRangeValidation = useMemo(
    () => validatePropertyDateRange(filters.check_in_from, filters.check_in_to),
    [filters.check_in_from, filters.check_in_to]
  );

  const bookingsQueryFilters = useMemo(
    () =>
      buildOperationsBookingQueryFilters({
        filters,
        debouncedSearch,
        branchId: scope.effectiveBranchId,
        page,
        limit: DEFAULT_BOOKINGS_PAGE_SIZE,
      }),
    [filters, debouncedSearch, scope.effectiveBranchId, page]
  );

  const bookingsState = useAsyncData<BookingsListResponse | null>(
    (signal) => {
      if (!canLoadDashboard || !bookingsQueryFilters) {
        return Promise.resolve(null);
      }
      return fetchBookings(bookingsQueryFilters, signal);
    },
    [canLoadDashboard, bookingsQueryFilters]
  );

  // Derived room view (reuse allRooms when Owner views All Active Branches)
  const activeRoomsList =
    scope.isOwner && scope.effectiveBranchId === null
      ? allRoomsState.data
      : scopedRoomsState.data;
  const activeRoomsLoading =
    scope.isOwner && scope.effectiveBranchId === null
      ? allRoomsState.loading
      : scopedRoomsState.loading;
  const activeRoomsError =
    scope.isOwner && scope.effectiveBranchId === null
      ? allRoomsState.error
      : scopedRoomsState.error;
  const reloadActiveRooms =
    scope.isOwner && scope.effectiveBranchId === null
      ? allRoomsState.reload
      : scopedRoomsState.reload;

  // Clear stale room status success banner if a post-mutation room reload fails
  useEffect(() => {
    if (activeRoomsError || (scope.isOwner && allRoomsState.error)) {
      setRoomStatusSuccess(null);
    }
  }, [activeRoomsError, scope.isOwner, allRoomsState.error]);

  const lifecycleRefreshError = useMemo(() => {
    const errors: string[] = [];
    if (bookingsState.error) {
      errors.push(`Unable to refresh booking list: ${bookingsState.error}`);
    }
    if (activeRoomsError) {
      errors.push(`Unable to refresh live room data: ${activeRoomsError}`);
    } else if (scope.isOwner && allRoomsState.error) {
      errors.push(`Unable to refresh portfolio room data: ${allRoomsState.error}`);
    }
    if (bookingCountsState.error) {
      errors.push(`Unable to refresh operational booking counts: ${bookingCountsState.error}`);
    } else if (bookingCountsState.data?.error) {
      errors.push(`Unable to refresh operational booking counts: ${bookingCountsState.data.error}`);
    }
    if (scope.isOwner && branchMetricsState.error) {
      errors.push(`Unable to refresh branch comparison metrics: ${branchMetricsState.error}`);
    }
    return errors.length > 0 ? errors.join(" ") : null;
  }, [
    bookingsState.error,
    activeRoomsError,
    scope.isOwner,
    allRoomsState.error,
    bookingCountsState.error,
    bookingCountsState.data,
    branchMetricsState.error,
  ]);

  // Suppress false lifecycle success banner if a post-action dashboard refresh fails
  useEffect(() => {
    if (lifecycleSuccess && lifecycleRefreshError) {
      setLifecycleSuccess(null);
      setLifecycleError(
        `Booking status updated on the server, but refreshing live dashboard data failed: ${lifecycleRefreshError}`
      );
    }
  }, [lifecycleSuccess, lifecycleRefreshError]);

  useEffect(() => {
    if (
      !selectedBooking ||
      (extensionFinancialSummary && extensionFinancialSummary.booking_id !== selectedBooking.id)
    ) {
      setExtensionFinancialSummary(null);
    }
  }, [selectedBooking, extensionFinancialSummary]);

  const resolvedSelectedBooking = useMemo(
    () =>
      resolveSelectedBookingWithLiveData(
        selectedBooking,
        bookingsState.data?.bookings,
        activeRoomsList
      ),
    [selectedBooking, bookingsState.data, activeRoomsList]
  );

  // Selected-booking payment history & authoritative balance with stale-response protection
  useEffect(() => {
    const targetBooking = resolvedSelectedBooking;
    const targetBookingId = targetBooking?.id ?? null;

    if (!canLoadDashboard || !targetBooking || targetBookingId === null) {
      bookingPaymentsRequestIdRef.current += 1;
      lastLoadedPaymentsBookingIdRef.current = null;
      setBookingPaymentsData(null);
      setBookingPaymentsError(null);
      setBookingPaymentsLoading(false);
      return;
    }

    if (lastLoadedPaymentsBookingIdRef.current !== targetBookingId) {
      lastLoadedPaymentsBookingIdRef.current = targetBookingId;
      setBookingPaymentsData(null);
      setBookingPaymentsError(null);
    }

    const requestId = ++bookingPaymentsRequestIdRef.current;
    const controller = new AbortController();
    setBookingPaymentsLoading(true);
    setBookingPaymentsError(null);

    loadAuthorizedBookingPayments({
      booking: targetBooking,
      scope,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted || requestId !== bookingPaymentsRequestIdRef.current) {
          return;
        }
        setBookingPaymentsData(result);
        setBookingPaymentsError(null);
        setBookingPaymentsLoading(false);
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          isAbortError(err) ||
          requestId !== bookingPaymentsRequestIdRef.current
        ) {
          return;
        }
        const message = extractErrorMessage(err, "Unable to load booking payment ledger.");
        setBookingPaymentsError(message);
        setBookingPaymentsLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [
    canLoadDashboard,
    resolvedSelectedBooking?.id,
    resolvedSelectedBooking?.branch_id,
    scope,
    bookingPaymentsReloadNonce,
  ]);

  const paymentRefreshError = useMemo(() => {
    const errors: string[] = [];
    if (bookingPaymentsError) {
      errors.push(`Unable to refresh booking payments: ${bookingPaymentsError}`);
    }
    if (paymentSummaryState.error) {
      errors.push(`Unable to refresh payment summary KPI: ${paymentSummaryState.error}`);
    }
    if (scope.isOwner && branchMetricsState.error) {
      errors.push(`Unable to refresh owner branch comparison: ${branchMetricsState.error}`);
    }
    if (bookingsState.error) {
      errors.push(`Unable to refresh booking list: ${bookingsState.error}`);
    }
    return errors.length > 0 ? errors.join(" ") : null;
  }, [
    bookingPaymentsError,
    paymentSummaryState.error,
    scope.isOwner,
    branchMetricsState.error,
    bookingsState.error,
  ]);

  // Suppress false payment success banner if a required post-action refresh fails
  useEffect(() => {
    if (paymentSuccess && paymentRefreshError) {
      setPaymentSuccess(null);
      setPaymentError(
        `Payment update succeeded on the server, but refreshing live dashboard data failed: ${paymentRefreshError}`
      );
    }
  }, [paymentSuccess, paymentRefreshError]);

  const roomSummary = useMemo(
    () => (activeRoomsList ? summarizeRoomOperationalStatuses(activeRoomsList) : null),
    [activeRoomsList]
  );

  const selectedBranchObj = useMemo(
    () => activeBranches.find((b) => b.id === scope.effectiveBranchId) ?? null,
    [activeBranches, scope.effectiveBranchId]
  );

  const scopeLabel = scope.isOwner
    ? selectedBranchObj
      ? selectedBranchObj.name
      : "All Active Branches"
    : user?.branch?.name ?? (scope.effectiveBranchId ? `Branch #${scope.effectiveBranchId}` : null);

  const kpiIcons = useMemo(
    () => ({
      "operational-occupancy": <BedDouble size={18} />,
      "today-net-collections": <IndianRupee size={18} />,
      "checked-in-stays": <Users size={18} />,
      "today-check-ins": <CalendarCheck2 size={18} />,
    }),
    []
  );

  const kpiItems = useMemo(() => {
    const input = {
      roomSummary,
      paymentSummary: paymentSummaryState.data,
      checkedInStaysCount: bookingCountsState.data?.checkedInStaysCount ?? null,
      todayCheckInsCount: bookingCountsState.data?.todayCheckInsCount ?? null,
      scopeLabel,
      icons: kpiIcons,
    };
    return scope.isOwner
      ? buildOwnerOperationsKpis(input)
      : buildBranchManagerOperationsKpis(input);
  }, [
    roomSummary,
    paymentSummaryState.data,
    bookingCountsState.data,
    scopeLabel,
    kpiIcons,
    scope.isOwner,
  ]);

  const kpisInitialLoading =
    activeRoomsLoading &&
    paymentSummaryState.loading &&
    bookingCountsState.loading &&
    !roomSummary &&
    !paymentSummaryState.data &&
    !bookingCountsState.data;

  const kpiWarning = useMemo(() => {
    const warnings: string[] = [];
    if (activeRoomsError) {
      warnings.push(activeRoomsError);
    }
    if (paymentSummaryState.error) {
      warnings.push(paymentSummaryState.error);
    }
    if (bookingCountsState.error) {
      warnings.push(bookingCountsState.error);
    }
    if (bookingCountsState.data?.error) {
      warnings.push(bookingCountsState.data.error);
    }
    return warnings.length > 0 ? warnings.join(" ") : null;
  }, [
    activeRoomsError,
    paymentSummaryState.error,
    bookingCountsState.error,
    bookingCountsState.data,
  ]);

  const comparisonRows = useMemo(() => {
    if (!scope.isOwner || activeBranches.length === 0) {
      return [];
    }
    return buildBranchComparisonRows(
      activeBranches,
      allRoomsState.data,
      branchMetricsState.data ?? {}
    );
  }, [scope.isOwner, activeBranches, allRoomsState.data, branchMetricsState.data]);

  const comparisonLoading =
    scope.isOwner &&
    ((branchesState.loading && activeBranches.length === 0) ||
      (allRoomsState.loading && allRoomsState.data === null) ||
      (branchMetricsState.loading && branchMetricsState.data === null));

  const comparisonError =
    scope.isOwner && branchesState.error && activeBranches.length === 0
      ? branchesState.error
      : null;

  const comparisonWarning =
    scope.isOwner && !comparisonError && allRoomsState.error
      ? allRoomsState.error
      : null;

  const handleBranchChange = useCallback(
    (nextBranchId: number | null) => {
      if (!scope.canSelectBranch) {
        return;
      }
      bookingPaymentsRequestIdRef.current += 1;
      lastLoadedPaymentsBookingIdRef.current = null;
      setSelectedBranchId(nextBranchId);
      setRoomStatusSuccess(null);
      setRoomStatusError(null);
      setSelectedBooking(null);
      setExtensionFinancialSummary(null);
      setLifecycleSuccess(null);
      setLifecycleError(null);
      setBookingPaymentsData(null);
      setBookingPaymentsError(null);
      setPaymentSuccess(null);
      setPaymentError(null);
      setPage(1);
    },
    [scope.canSelectBranch]
  );

  const reloadBookingPayments = useCallback(() => {
    if (resolvedSelectedBooking) {
      setBookingPaymentsReloadNonce((n) => n + 1);
    }
  }, [resolvedSelectedBooking]);

  const reloadSyncedRooms = useCallback(() => {
    if (scope.isOwner) {
      allRoomsState.reload();
    }
    if (needsScopedRoomsFetch) {
      scopedRoomsState.reload();
    }
  }, [scope.isOwner, needsScopedRoomsFetch, allRoomsState, scopedRoomsState]);

  const reloadLifecycleSyncedData = useCallback(() => {
    bookingsState.reload();
    bookingCountsState.reload();
    reloadSyncedRooms();
    reloadBookingPayments();
    if (scope.isOwner) {
      branchMetricsState.reload();
    }
  }, [
    bookingsState,
    bookingCountsState,
    reloadSyncedRooms,
    reloadBookingPayments,
    scope.isOwner,
    branchMetricsState,
  ]);

  const reloadPaymentSyncedData = useCallback(() => {
    reloadBookingPayments();
    paymentSummaryState.reload();
    bookingsState.reload();
    if (scope.isOwner) {
      branchMetricsState.reload();
    }
  }, [
    reloadBookingPayments,
    paymentSummaryState,
    bookingsState,
    scope.isOwner,
    branchMetricsState,
  ]);

  const handleUpdateRoomStatus = useCallback(
    async (
      roomId: number,
      targetStatus: ManualRoomStatusTarget,
      notes?: string | null
    ) => {
      await executeRoomStatusUpdate({
        roomId,
        targetStatus,
        notes,
        scope,
        rooms: activeRoomsList ?? [],
        busyRoomId,
        inFlightRef: roomMutationInFlightRef,
        setBusyRoomId,
        setSuccessMessage: setRoomStatusSuccess,
        setErrorMessage: setRoomStatusError,
        reloadRooms: reloadSyncedRooms,
      });
    },
    [scope, activeRoomsList, busyRoomId, reloadSyncedRooms]
  );

  const handleSelectBooking = useCallback((booking: StaffBooking) => {
    setLifecycleSuccess(null);
    setLifecycleError(null);
    setExtensionFinancialSummary(null);
    setPaymentSuccess(null);
    setPaymentError(null);
    setSelectedBooking((prev) => {
      const next = prev?.id === booking.id ? null : booking;
      if (!next || next.id !== lastLoadedPaymentsBookingIdRef.current) {
        bookingPaymentsRequestIdRef.current += 1;
        setBookingPaymentsData(null);
        setBookingPaymentsError(null);
      }
      return next;
    });
  }, []);

  const handleClearSelectedBooking = useCallback(() => {
    bookingPaymentsRequestIdRef.current += 1;
    lastLoadedPaymentsBookingIdRef.current = null;
    setSelectedBooking(null);
    setExtensionFinancialSummary(null);
    setBookingPaymentsData(null);
    setBookingPaymentsError(null);
    setPaymentSuccess(null);
    setPaymentError(null);
  }, []);

  const handleCheckInBooking = useCallback(
    async (bookingId: number) => {
      await executeBookingLifecycleAction({
        bookingId,
        action: "check_in",
        scope,
        booking: resolvedSelectedBooking,
        bookings: bookingsState.data?.bookings ?? [],
        busyBookingId,
        inFlightRef: lifecycleMutationInFlightRef,
        setBusyBookingId,
        setSuccessMessage: setLifecycleSuccess,
        setErrorMessage: setLifecycleError,
        reloadData: reloadLifecycleSyncedData,
        onBookingUpdated: setSelectedBooking,
      });
    },
    [scope, resolvedSelectedBooking, bookingsState.data, busyBookingId, reloadLifecycleSyncedData]
  );

  const handleCheckOutBooking = useCallback(
    async (bookingId: number) => {
      await executeBookingLifecycleAction({
        bookingId,
        action: "check_out",
        scope,
        booking: resolvedSelectedBooking,
        bookings: bookingsState.data?.bookings ?? [],
        busyBookingId,
        inFlightRef: lifecycleMutationInFlightRef,
        setBusyBookingId,
        setSuccessMessage: setLifecycleSuccess,
        setErrorMessage: setLifecycleError,
        reloadData: reloadLifecycleSyncedData,
        onBookingUpdated: setSelectedBooking,
      });
    },
    [scope, resolvedSelectedBooking, bookingsState.data, busyBookingId, reloadLifecycleSyncedData]
  );

  const handleExtendBooking = useCallback(
    async (bookingId: number, payload: ExtendBookingPayload) => {
      await executeBookingExtension({
        bookingId,
        payload,
        scope,
        booking: resolvedSelectedBooking,
        bookings: bookingsState.data?.bookings ?? [],
        busyBookingId,
        inFlightRef: lifecycleMutationInFlightRef,
        setBusyBookingId,
        setSuccessMessage: setLifecycleSuccess,
        setErrorMessage: setLifecycleError,
        reloadData: reloadLifecycleSyncedData,
        onBookingUpdated: setSelectedBooking,
        onFinancialSummary: setExtensionFinancialSummary,
      });
    },
    [scope, resolvedSelectedBooking, bookingsState.data, busyBookingId, reloadLifecycleSyncedData]
  );

  const handleCreatePayment = useCallback(
    async (payload: CreatePaymentPayload) => {
      await executeRecordPayment({
        bookingId: payload.booking_id,
        payload,
        scope,
        booking: resolvedSelectedBooking,
        bookings: bookingsState.data?.bookings ?? [],
        financialSummary: bookingPaymentsData,
        busyBookingId,
        busyPaymentId,
        inFlightRef: lifecycleMutationInFlightRef,
        setBusyBookingId,
        setBusyPaymentId,
        setSuccessMessage: setPaymentSuccess,
        setErrorMessage: setPaymentError,
        reloadData: reloadPaymentSyncedData,
      });
    },
    [
      scope,
      resolvedSelectedBooking,
      bookingsState.data,
      bookingPaymentsData,
      busyBookingId,
      busyPaymentId,
      reloadPaymentSyncedData,
    ]
  );

  const handleUpdatePaymentStatus = useCallback(
    async (paymentId: number, payload: UpdatePaymentStatusPayload) => {
      await executeUpdatePaymentStatus({
        paymentId,
        payload,
        scope,
        booking: resolvedSelectedBooking,
        bookings: bookingsState.data?.bookings ?? [],
        bookingPayments: bookingPaymentsData,
        busyBookingId,
        busyPaymentId,
        inFlightRef: lifecycleMutationInFlightRef,
        setBusyBookingId,
        setBusyPaymentId,
        setSuccessMessage: setPaymentSuccess,
        setErrorMessage: setPaymentError,
        reloadData: reloadPaymentSyncedData,
      });
    },
    [
      scope,
      resolvedSelectedBooking,
      bookingsState.data,
      bookingPaymentsData,
      busyBookingId,
      busyPaymentId,
      reloadPaymentSyncedData,
    ]
  );

  const handleRefundPayment = useCallback(
    async (paymentId: number, payload: RefundPaymentPayload) => {
      await executeRefundPayment({
        paymentId,
        payload,
        scope,
        booking: resolvedSelectedBooking,
        bookings: bookingsState.data?.bookings ?? [],
        bookingPayments: bookingPaymentsData,
        busyBookingId,
        busyPaymentId,
        inFlightRef: lifecycleMutationInFlightRef,
        setBusyBookingId,
        setBusyPaymentId,
        setSuccessMessage: setPaymentSuccess,
        setErrorMessage: setPaymentError,
        reloadData: reloadPaymentSyncedData,
      });
    },
    [
      scope,
      resolvedSelectedBooking,
      bookingsState.data,
      bookingPaymentsData,
      busyBookingId,
      busyPaymentId,
      reloadPaymentSyncedData,
    ]
  );

  const handleFiltersChange = useCallback(
    (next: BookingFilterState) => {
      const nonSearchChanged =
        next.status !== filters.status ||
        next.booking_type !== filters.booking_type ||
        next.booking_source !== filters.booking_source ||
        next.check_in_from !== filters.check_in_from ||
        next.check_in_to !== filters.check_in_to;

      setFilters(next);
      if (nonSearchChanged) {
        setPage(1);
      }
    },
    [filters]
  );

  const handleResetFilters = useCallback(() => {
    setFilters(EMPTY_BOOKING_FILTERS);
    setDebouncedSearch("");
    setPage(1);
  }, []);

  const handleRefreshBookings = useCallback(() => {
    const trimmed = filters.q.trim();
    if (trimmed !== debouncedSearch) {
      setDebouncedSearch(trimmed);
      setPage(1);
      return;
    }
    bookingsState.reload();
  }, [filters.q, debouncedSearch, bookingsState]);

  const handleRetryComparison = useCallback(() => {
    setDateRefreshKey((n) => n + 1);
    branchesState.reload();
    allRoomsState.reload();
    branchMetricsState.reload();
  }, [branchesState, allRoomsState, branchMetricsState]);

  const handleRefreshDashboard = useCallback(() => {
    setDateRefreshKey((n) => n + 1);
    if (scope.isOwner) {
      branchesState.reload();
      allRoomsState.reload();
      branchMetricsState.reload();
    }
    if (needsScopedRoomsFetch) {
      scopedRoomsState.reload();
    }
    paymentSummaryState.reload();
    bookingCountsState.reload();
    bookingsState.reload();
    reloadBookingPayments();
  }, [
    scope.isOwner,
    needsScopedRoomsFetch,
    branchesState,
    allRoomsState,
    branchMetricsState,
    scopedRoomsState,
    paymentSummaryState,
    bookingCountsState,
    bookingsState,
    reloadBookingPayments,
  ]);

  const refreshingAny =
    branchesState.loading ||
    allRoomsState.loading ||
    scopedRoomsState.loading ||
    paymentSummaryState.loading ||
    bookingCountsState.loading ||
    branchMetricsState.loading ||
    bookingsState.loading ||
    bookingPaymentsLoading;

  return (
    <OperationsDashboardView
      user={user}
      scope={scope}
      branches={activeBranches}
      branchesLoading={branchesState.loading}
      branchesError={branchesState.error}
      onRetryBranches={branchesState.reload}
      selectedBranchId={selectedBranchId}
      onBranchChange={handleBranchChange}
      kpiItems={kpiItems}
      kpisLoading={kpisInitialLoading}
      kpiWarning={kpiWarning}
      comparisonRows={comparisonRows}
      comparisonLoading={comparisonLoading}
      comparisonError={comparisonError}
      comparisonWarning={comparisonWarning}
      onRetryComparison={handleRetryComparison}
      rooms={activeRoomsList ?? []}
      roomSummary={roomSummary}
      roomsLoading={activeRoomsLoading}
      roomsError={activeRoomsError}
      onRetryRooms={reloadActiveRooms}
      busyRoomId={busyRoomId}
      roomStatusSuccess={roomStatusSuccess}
      roomStatusError={roomStatusError}
      onUpdateRoomStatus={handleUpdateRoomStatus}
      onDismissRoomStatusSuccess={() => setRoomStatusSuccess(null)}
      onDismissRoomStatusError={() => setRoomStatusError(null)}
      filters={filters}
      onFiltersChange={handleFiltersChange}
      onResetFilters={handleResetFilters}
      onRefreshBookings={handleRefreshBookings}
      dateRangeError={dateRangeValidation.valid ? null : dateRangeValidation.error}
      bookingsData={bookingsState.data}
      bookingsLoading={bookingsState.loading}
      bookingsError={bookingsState.error}
      onRetryBookings={bookingsState.reload}
      onPageChange={setPage}
      selectedBooking={resolvedSelectedBooking}
      onSelectBooking={handleSelectBooking}
      onClearSelectedBooking={handleClearSelectedBooking}
      busyBookingId={busyBookingId}
      lifecycleSuccess={lifecycleSuccess}
      lifecycleError={lifecycleError}
      onCheckInBooking={handleCheckInBooking}
      onCheckOutBooking={handleCheckOutBooking}
      onExtendBooking={handleExtendBooking}
      extensionFinancialSummary={extensionFinancialSummary}
      onDismissExtensionFinancialSummary={() => setExtensionFinancialSummary(null)}
      onDismissLifecycleSuccess={() => setLifecycleSuccess(null)}
      onDismissLifecycleError={() => setLifecycleError(null)}
      bookingPayments={bookingPaymentsData}
      bookingPaymentsLoading={bookingPaymentsLoading}
      bookingPaymentsError={bookingPaymentsError}
      onRetryBookingPayments={reloadPaymentSyncedData}
      busyPaymentId={busyPaymentId}
      paymentSuccess={paymentSuccess}
      paymentError={paymentError}
      onCreatePayment={handleCreatePayment}
      onUpdatePaymentStatus={handleUpdatePaymentStatus}
      onRefundPayment={handleRefundPayment}
      onDismissPaymentSuccess={() => setPaymentSuccess(null)}
      onDismissPaymentError={() => setPaymentError(null)}
      onRefreshDashboard={handleRefreshDashboard}
      refreshingAny={refreshingAny}
    />
  );
}
