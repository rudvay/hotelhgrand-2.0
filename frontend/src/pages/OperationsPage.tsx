import {
  AlertTriangle,
  BedDouble,
  Bell,
  Building2,
  CalendarCheck2,
  CalendarPlus,
  Download,
  IndianRupee,
  RefreshCw,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, ButtonLink } from "../components/common/Button";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import { BookingEditModal } from "../components/operations/BookingEditModal";
import { BookingInspectModal } from "../components/operations/BookingInspectModal";
import { StaffBookingCreateModal } from "../components/operations/StaffBookingCreateModal";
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
import { NotificationsPanel } from "../components/operations/NotificationsPanel";
import { OperationalQueuesSection } from "../components/operations/OperationalQueuesSection";
import { OwnerFeedbackSection } from "../components/operations/OwnerFeedbackSection";
import {
  RoomStatusActionsPanel,
} from "../components/operations/RoomStatusActionsPanel";
import { RoomStatusStrip } from "../components/operations/RoomStatusStrip";
import { useAuth } from "../context/AuthContext";
import { useAsyncData, type AsyncState } from "../hooks/useAsyncData";
import { ApiError } from "../services/api";
import { fetchStaffRooms, patchStaffRoomStatus } from "../services/inventoryApi";
import {
  cancelBooking,
  checkInBooking,
  checkOutBooking,
  confirmBooking,
  createBooking,
  createPayment,
  downloadCustomersExcelExport,
  fetchBooking,
  fetchBookingPayments,
  fetchBookings,
  fetchNotifications,
  fetchPaymentSummary,
  fetchUnreadNotificationCount,
  markAllNotificationsRead,
  markNotificationRead,
  markBookingNoShow,
  refundPayment,
  updateBooking,
  updatePaymentStatus,
  type BookingsListFilters,
} from "../services/operationsApi";
import { fetchOwnerFeedback, fetchOwnerFeedbackSummary } from "../services/feedbackApi";
import { fetchPublicBranches } from "../services/publicApi";
import type {
  AuthUser,
  BookingFinancialSummary,
  BookingPaymentsResponse,
  BookingsListResponse,
  CreateBookingPayload,
  CreatePaymentPayload,
  DashboardNotificationRecord,
  DashboardNotificationType,
  OwnerFeedbackListResponse,
  OwnerFeedbackSummaryResponse,
  PaymentRecord,
  PaymentSummaryResponse,
  PublicBranch,
  RefundPaymentPayload,
  StaffBooking,
  StaffRoom,
  UpdateBookingPayload,
  UpdatePaymentStatusPayload,
} from "../types/api";
import { formatInr } from "../utils/format";
import {
  buildBranchComparisonRows,
  buildBranchManagerOperationsKpis,
  buildOwnerOperationsKpis,
  canFailPendingPayment,
  canManuallyUpdateRoomStatus,
  countReservedAvailableRooms,
  getCancelBookingBlockReason,
  getCheckInBlockReason,
  getCheckOutBlockReason,
  getCompletePendingPaymentBlockReason,
  getConfirmBookingBlockReason,
  getEditBookingBlockReason,
  getMarkNoShowBlockReason,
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
  validatePaymentCreationInput,
  validatePaymentRefundInput,
  validatePropertyDateRange,
  validateRefundReason,
  type BranchOperationalMetricsInput,
  type ManualRoomStatusTarget,
  type OperationalQueueTab,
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

export interface TrackedReloadTask {
  label: string;
  promise: Promise<void>;
}

interface ReloadWaiter {
  targetNonce: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

function settleWaitersForNonce(
  waitersRef: { current: ReloadWaiter[] },
  completedNonce: number,
  error?: unknown
): void {
  if (waitersRef.current.length === 0) {
    return;
  }
  const remaining: ReloadWaiter[] = [];
  for (const waiter of waitersRef.current) {
    if (waiter.targetNonce <= completedNonce) {
      if (error !== undefined) {
        waiter.reject(error);
      } else {
        waiter.resolve();
      }
    } else {
      remaining.push(waiter);
    }
  }
  waitersRef.current = remaining;
}

/**
 * Await every dashboard reload task via Promise.allSettled to prevent unhandled rejections and
 * surface a single combined Error when one or more dashboard sections fail to refresh.
 */
export async function awaitTrackedReloadTasks(
  tasks: readonly TrackedReloadTask[]
): Promise<void> {
  if (tasks.length === 0) {
    return;
  }
  const settled = await Promise.allSettled(tasks.map((task) => task.promise));
  const failures: string[] = [];
  settled.forEach((result, index) => {
    if (result.status === "rejected") {
      const reason = extractErrorMessage(result.reason, "Refresh failed.");
      failures.push(`${tasks[index].label}: ${reason}`);
    }
  });
  if (failures.length > 0) {
    throw new Error(failures.join(" "));
  }
}

function useTrackedAsyncData<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
  getSoftError?: (data: T) => string | null
): AsyncState<T> & { reloadAsync: () => Promise<void> } {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const getSoftErrorRef = useRef(getSoftError);
  getSoftErrorRef.current = getSoftError;

  const reloadNonceRef = useRef<number>(0);
  const pendingWaitersRef = useRef<ReloadWaiter[]>([]);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      const waiters = pendingWaitersRef.current.splice(0);
      for (const waiter of waiters) {
        waiter.resolve();
      }
    };
  }, []);

  const trackedLoader = useCallback(async (signal: AbortSignal): Promise<T> => {
    const startedNonce = reloadNonceRef.current;
    try {
      const result = await loaderRef.current(signal);
      if (!signal.aborted) {
        const softError = getSoftErrorRef.current ? getSoftErrorRef.current(result) : null;
        if (softError) {
          settleWaitersForNonce(pendingWaitersRef, startedNonce, new Error(softError));
        } else {
          settleWaitersForNonce(pendingWaitersRef, startedNonce);
        }
      }
      return result;
    } catch (err) {
      if (!signal.aborted && !isAbortError(err)) {
        settleWaitersForNonce(pendingWaitersRef, startedNonce, err);
      }
      throw err;
    }
  }, []);

  const state = useAsyncData<T>(trackedLoader, deps);

  const reloadAsync = useCallback(() => {
    const nextNonce = reloadNonceRef.current + 1;
    reloadNonceRef.current = nextNonce;
    return new Promise<void>((resolve, reject) => {
      if (!isMountedRef.current) {
        resolve();
        return;
      }
      pendingWaitersRef.current.push({
        targetNonce: nextNonce,
        resolve,
        reject,
      });
      state.reload();
    });
  }, [state.reload]);

  return {
    ...state,
    reloadAsync,
  };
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
    ...(filters.cancellation_initiator
      ? { cancellation_initiator: filters.cancellation_initiator }
      : {}),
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
  cancellationReason?: string | null;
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

interface BookingLifecycleActionDescriptor {
  actionLabel: string;
  pastTenseVerb: string;
  getBlockReason: (booking: StaffBooking, scope: OperationsRoleScope) => string | null;
  executeApi: (bookingId: number, cancellationReason?: string) => Promise<StaffBooking>;
  buildSuccessMessage: (updatedBooking: StaffBooking) => string;
  conflictFallback: string;
  genericFallback: string;
}

function formatMutationRoomLabel(booking: StaffBooking): string {
  const roomNumber = booking.room?.room_number?.trim();
  return roomNumber ? `Room ${roomNumber}` : `Room #${booking.room_id}`;
}

const BOOKING_LIFECYCLE_ACTION_DESCRIPTORS: Record<
  BookingLifecycleActionKind,
  BookingLifecycleActionDescriptor
> = {
  confirm: {
    actionLabel: "confirm this booking",
    pastTenseVerb: "confirmed",
    getBlockReason: (booking, scope) => getConfirmBookingBlockReason(booking, scope),
    executeApi: (bookingId) => confirmBooking(bookingId),
    buildSuccessMessage: (updatedBooking) =>
      `Booking ${updatedBooking.booking_reference} confirmed and room slot reserved.`,
    conflictFallback:
      "Booking confirmation blocked by a room or schedule conflict. Authoritative data refreshed.",
    genericFallback: "Unable to confirm booking.",
  },
  check_in: {
    actionLabel: "perform check-in",
    pastTenseVerb: "checked in",
    getBlockReason: (booking) => getCheckInBlockReason(booking),
    executeApi: (bookingId) => checkInBooking(bookingId),
    buildSuccessMessage: (updatedBooking) =>
      `Booking ${updatedBooking.booking_reference} checked in. ${formatMutationRoomLabel(updatedBooking)} is now Occupied.`,
    conflictFallback:
      "Check-in blocked by a booking or room state conflict. Authoritative data refreshed.",
    genericFallback: "Unable to complete booking check-in.",
  },
  check_out: {
    actionLabel: "perform check-out",
    pastTenseVerb: "checked out",
    getBlockReason: (booking) => getCheckOutBlockReason(booking),
    executeApi: (bookingId) => checkOutBooking(bookingId),
    buildSuccessMessage: (updatedBooking) =>
      `Booking ${updatedBooking.booking_reference} checked out. ${formatMutationRoomLabel(updatedBooking)} is now Cleaning.`,
    conflictFallback: "Check-out blocked by the booking's current state. Authoritative data refreshed.",
    genericFallback: "Unable to complete booking check-out.",
  },
  cancel: {
    actionLabel: "cancel this booking",
    pastTenseVerb: "cancelled",
    getBlockReason: (booking, scope) => getCancelBookingBlockReason(booking, scope),
    executeApi: (bookingId, reason) => cancelBooking(bookingId, reason),
    buildSuccessMessage: (updatedBooking) =>
      `Booking ${updatedBooking.booking_reference} cancelled. No automatic refund was processed; review any collected payments in the Payments panel.`,
    conflictFallback:
      "Cancellation blocked by the booking's current state. Authoritative data refreshed.",
    genericFallback: "Unable to cancel booking.",
  },
  no_show: {
    actionLabel: "mark this booking as no-show",
    pastTenseVerb: "marked as no-show",
    getBlockReason: (booking, scope) => getMarkNoShowBlockReason(booking, scope),
    executeApi: (bookingId) => markBookingNoShow(bookingId),
    buildSuccessMessage: (updatedBooking) =>
      `Booking ${updatedBooking.booking_reference} marked as no-show. Its time slot is no longer blocking; existing payments remain unchanged.`,
    conflictFallback:
      "No-show transition blocked by the booking's current state. Authoritative data refreshed.",
    genericFallback: "Unable to mark booking as no-show.",
  },
};

/**
 * Execute a role-scoped booking lifecycle transition (confirm, check_in, check_out, cancel,
 * or no_show) without optimistic local state mutation, preventing same-tick duplicate
 * submissions via inFlightRef and refreshing booking, KPI/count, room, payment, and
 * owner branch-comparison data after success or 409 conflicts.
 */
export async function executeBookingLifecycleAction(
  input: BookingLifecycleMutationInput
): Promise<StaffBooking | null> {
  const {
    bookingId,
    action,
    cancellationReason,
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

  const descriptor = BOOKING_LIFECYCLE_ACTION_DESCRIPTORS[action];

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    setSuccessMessage(null);
    setErrorMessage(
      `Your account does not have an authorized branch scope to ${descriptor.actionLabel}.`
    );
    return null;
  }

  const targetBooking =
    booking && booking.id === bookingId
      ? booking
      : bookings.find((item) => item.id === bookingId) ?? null;

  if (!targetBooking) {
    setSuccessMessage(null);
    setErrorMessage(`Select a valid reservation before attempting to ${descriptor.actionLabel}.`);
    return null;
  }

  if (scope.isBranchManager && targetBooking.branch_id !== scope.effectiveBranchId) {
    setSuccessMessage(null);
    setErrorMessage("Branch managers can only manage bookings in their assigned branch.");
    return null;
  }

  const blockReason = descriptor.getBlockReason(targetBooking, scope);
  if (blockReason) {
    setSuccessMessage(null);
    setErrorMessage(blockReason);
    return null;
  }

  const normalizedReason =
    typeof cancellationReason === "string" && cancellationReason.trim()
      ? cancellationReason.trim()
      : undefined;

  if (inFlightRef) {
    inFlightRef.current = bookingId;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setBusyBookingId(bookingId);

  try {
    const updatedBooking = await descriptor.executeApi(bookingId, normalizedReason);

    try {
      await reloadData();
    } catch (reloadErr) {
      setSuccessMessage(null);
      setErrorMessage(
        reloadErr instanceof Error && reloadErr.message
          ? `Booking ${updatedBooking.booking_reference} ${descriptor.pastTenseVerb}, but refreshing live dashboard data failed: ${reloadErr.message}`
          : `Booking ${updatedBooking.booking_reference} ${descriptor.pastTenseVerb}, but refreshing live dashboard data failed.`
      );
      return updatedBooking;
    }

    onBookingUpdated?.(updatedBooking);
    setSuccessMessage(descriptor.buildSuccessMessage(updatedBooking));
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
        setErrorMessage(err.message || descriptor.conflictFallback);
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
      setErrorMessage(err.message || descriptor.genericFallback);
      return null;
    }

    setErrorMessage(
      err instanceof Error && err.message ? err.message : descriptor.genericFallback
    );
    return null;
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setBusyBookingId(null);
  }
}

export interface BookingEditMutationInput {
  bookingId: number;
  payload: UpdateBookingPayload;
  scope: OperationsRoleScope;
  booking: StaffBooking | null;
  bookings?: readonly StaffBooking[];
  busyBookingId: number | null;
  inFlightRef?: { current: number | null };
  setBusyBookingId: (bookingId: number | null) => void;
  setSuccessMessage: (message: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  setModalErrorMessage?: (message: string | null) => void;
  reloadData: () => void | Promise<void>;
  onBookingUpdated?: (booking: StaffBooking) => void;
}

export interface BookingEditMutationResult {
  booking: StaffBooking;
  refreshed: boolean;
}

/**
 * Submit staff booking detail updates (guest count and special requests) using the shared
 * synchronous inFlightRef mutation lock and authoritative server recalculation + dashboard refresh.
 */
export async function executeUpdateStaffBooking(
  input: BookingEditMutationInput
): Promise<BookingEditMutationResult | null> {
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
    setModalErrorMessage,
    reloadData,
    onBookingUpdated,
  } = input;

  if (busyBookingId !== null || (inFlightRef !== undefined && inFlightRef.current !== null)) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    const message = "Your account does not have an authorized branch scope to edit booking details.";
    setSuccessMessage(null);
    setErrorMessage(message);
    setModalErrorMessage?.(message);
    return null;
  }

  const targetBooking =
    booking && booking.id === bookingId
      ? booking
      : bookings.find((item) => item.id === bookingId) ?? null;

  if (!targetBooking) {
    const message = "Select a valid reservation before saving booking detail changes.";
    setSuccessMessage(null);
    setErrorMessage(message);
    setModalErrorMessage?.(message);
    return null;
  }

  const editBlockReason = getEditBookingBlockReason(targetBooking, scope);
  if (editBlockReason) {
    setSuccessMessage(null);
    setErrorMessage(editBlockReason);
    setModalErrorMessage?.(editBlockReason);
    return null;
  }

  if (Object.keys(payload).length === 0) {
    const message = "No booking changes were detected to save.";
    setSuccessMessage(null);
    setErrorMessage(message);
    setModalErrorMessage?.(message);
    return null;
  }

  if (
    payload.guest_count !== undefined &&
    (!Number.isInteger(payload.guest_count) || payload.guest_count < 1)
  ) {
    const message = "Guest count must be a whole number of at least 1.";
    setSuccessMessage(null);
    setErrorMessage(message);
    setModalErrorMessage?.(message);
    return null;
  }

  if (inFlightRef) {
    inFlightRef.current = bookingId;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setModalErrorMessage?.(null);
  setBusyBookingId(bookingId);

  const fallbackError = "Unable to update booking details.";

  try {
    const updatedBooking = await updateBooking(bookingId, payload);

    try {
      await reloadData();
    } catch (reloadErr) {
      onBookingUpdated?.(updatedBooking);
      const refreshError =
        reloadErr instanceof Error && reloadErr.message
          ? `Booking ${updatedBooking.booking_reference} updated on the server, but refreshing live dashboard data failed: ${reloadErr.message}`
          : `Booking ${updatedBooking.booking_reference} updated on the server, but refreshing live dashboard data failed.`;
      setSuccessMessage(null);
      setErrorMessage(refreshError);
      setModalErrorMessage?.(refreshError);
      return { booking: updatedBooking, refreshed: false };
    }

    onBookingUpdated?.(updatedBooking);
    setModalErrorMessage?.(null);
    setSuccessMessage(
      `Booking ${updatedBooking.booking_reference} details updated (${formatInr(updatedBooking.total_amount)}).`
    );
    return { booking: updatedBooking, refreshed: true };
  } catch (err) {
    setSuccessMessage(null);
    let failureMessage = fallbackError;
    if (err instanceof ApiError) {
      if (err.status === 409) {
        try {
          await reloadData();
        } catch {
          // Preserve conflict message below even if background reload fails
        }
        failureMessage =
          err.message ||
          "Booking update conflicted with an existing booking, collected payment amount, or room state. Authoritative data refreshed.";
      } else if (err.status === 400) {
        failureMessage = err.message || "Invalid booking update details.";
      } else if (err.status === 401) {
        failureMessage =
          err.message || "Your session has expired. Please sign in again to continue.";
      } else if (err.status === 403) {
        failureMessage =
          err.message || "You do not have permission to edit the selected booking.";
      } else if (err.status === 404) {
        failureMessage = err.message || "The selected booking could not be found.";
      } else {
        failureMessage = err.message || fallbackError;
      }
    } else if (err instanceof Error && err.message) {
      failureMessage = err.message;
    }

    setErrorMessage(failureMessage);
    setModalErrorMessage?.(failureMessage);
    return null;
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setBusyBookingId(null);
  }
}

export interface StaffBookingCreateMutationInput {
  payload: CreateBookingPayload;
  scope: OperationsRoleScope;
  busyBookingId: number | null;
  isCreating: boolean;
  inFlightRef?: { current: number | null };
  setCreating: (creating: boolean) => void;
  setSuccessMessage: (message: string | null) => void;
  setErrorMessage: (message: string | null) => void;
  setModalErrorMessage?: (message: string | null) => void;
  onAvailabilityConflict?: () => void;
  reloadData: () => void | Promise<void>;
  onBookingCreated?: (booking: StaffBooking) => void;
}

export interface StaffBookingCreateMutationResult {
  booking: StaffBooking;
  refreshed: boolean;
}

/**
 * Execute staff offline or walk-in booking creation via POST /api/bookings, sharing the synchronous
 * inFlightRef mutation lock and preserving pending status (never confirms or records payment).
 */
export async function executeCreateStaffBooking(
  input: StaffBookingCreateMutationInput
): Promise<StaffBookingCreateMutationResult | null> {
  const {
    payload,
    scope,
    busyBookingId,
    isCreating,
    inFlightRef,
    setCreating,
    setSuccessMessage,
    setErrorMessage,
    setModalErrorMessage,
    onAvailabilityConflict,
    reloadData,
    onBookingCreated,
  } = input;

  if (
    isCreating ||
    busyBookingId !== null ||
    (inFlightRef !== undefined && inFlightRef.current !== null)
  ) {
    return null;
  }

  if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
    const message =
      "Your account does not have an authorized branch scope to create bookings.";
    setSuccessMessage(null);
    setErrorMessage(message);
    setModalErrorMessage?.(message);
    return null;
  }

  if (
    typeof payload.user_id !== "number" ||
    !Number.isSafeInteger(payload.user_id) ||
    payload.user_id < 1
  ) {
    const message = "Select an active customer before creating a booking.";
    setSuccessMessage(null);
    setErrorMessage(message);
    setModalErrorMessage?.(message);
    return null;
  }

  const hasRoomId =
    typeof payload.room_id === "number" &&
    Number.isSafeInteger(payload.room_id) &&
    payload.room_id >= 1;
  const hasCategoryId =
    typeof payload.category_id === "number" &&
    Number.isSafeInteger(payload.category_id) &&
    payload.category_id >= 1;
  if (!hasRoomId && !hasCategoryId) {
    const message = "Select an available room before creating a booking.";
    setSuccessMessage(null);
    setErrorMessage(message);
    setModalErrorMessage?.(message);
    return null;
  }

  if (
    scope.isBranchManager &&
    (typeof payload.branch_id !== "number" ||
      !Number.isSafeInteger(payload.branch_id) ||
      payload.branch_id !== scope.effectiveBranchId)
  ) {
    const message =
      "Branch managers can only create bookings in their assigned branch.";
    setSuccessMessage(null);
    setErrorMessage(message);
    setModalErrorMessage?.(message);
    return null;
  }

  if (inFlightRef) {
    inFlightRef.current = -1;
  }
  setSuccessMessage(null);
  setErrorMessage(null);
  setModalErrorMessage?.(null);
  setCreating(true);

  const fallbackError = "Unable to create booking.";

  try {
    const createdBooking = await createBooking(payload);

    try {
      await reloadData();
    } catch (reloadErr) {
      onBookingCreated?.(createdBooking);
      const refreshError =
        reloadErr instanceof Error && reloadErr.message
          ? `Pending booking ${createdBooking.booking_reference} created on the server, but refreshing live dashboard data failed: ${reloadErr.message}`
          : `Pending booking ${createdBooking.booking_reference} created on the server, but refreshing live dashboard data failed.`;
      setSuccessMessage(null);
      setErrorMessage(refreshError);
      setModalErrorMessage?.(refreshError);
      return { booking: createdBooking, refreshed: false };
    }

    onBookingCreated?.(createdBooking);
    setModalErrorMessage?.(null);
    setSuccessMessage(
      createdBooking.status === "confirmed"
        ? `Confirmed booking ${createdBooking.booking_reference} created (${formatInr(
            createdBooking.total_amount
          )}${
            createdBooking.paid_amount && createdBooking.paid_amount > 0
              ? ` · Paid ${formatInr(createdBooking.paid_amount)}`
              : ""
          }).`
        : `Pending booking ${createdBooking.booking_reference} created (${formatInr(
            createdBooking.total_amount
          )}). Confirm to lock the slot and record payments separately.`
    );
    return { booking: createdBooking, refreshed: true };
  } catch (err) {
    setSuccessMessage(null);
    let failureMessage = fallbackError;
    if (err instanceof ApiError) {
      if (err.status === 409) {
        onAvailabilityConflict?.();
        try {
          await reloadData();
        } catch {
          // Preserve conflict message below even if background reload fails
        }
        failureMessage = err.message
          ? `${err.message} Room availability may have changed — refresh availability before retrying.`
          : "Room availability may have changed or conflicts with another reservation. Refresh availability before retrying.";
      } else if (err.status === 400) {
        failureMessage = err.message || "Invalid booking creation details.";
      } else if (err.status === 401) {
        failureMessage =
          err.message || "Your session has expired. Please sign in again to continue.";
      } else if (err.status === 403) {
        failureMessage =
          err.message || "You do not have permission to create bookings for this branch or customer.";
      } else if (err.status === 404) {
        failureMessage =
          err.message || "Selected customer or room could not be found.";
      } else {
        failureMessage = err.message || fallbackError;
      }
    } else if (err instanceof Error && err.message) {
      failureMessage = err.message;
    }

    setErrorMessage(failureMessage);
    setModalErrorMessage?.(failureMessage);
    return null;
  } finally {
    if (inFlightRef) {
      inFlightRef.current = null;
    }
    setCreating(false);
  }
}

/**
 * Sync the selected booking snapshot against freshly loaded booking and room server data
 * without mutating the source objects.
 */
export function resolveSelectedBookingWithLiveData(
  selectedBooking: StaffBooking | null,
  bookings: readonly StaffBooking[] | null | undefined,
  rooms: readonly StaffRoom[] | null | undefined,
  queueBookings?: readonly StaffBooking[] | null | undefined
): StaffBooking | null {
  if (!selectedBooking) {
    return null;
  }
  const refreshedBooking =
    bookings?.find((item) => item.id === selectedBooking.id) ??
    queueBookings?.find((item) => item.id === selectedBooking.id) ??
    selectedBooking;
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
  onConfirmBooking?: (bookingId: number) => void | Promise<void>;
  onEditBooking?: (booking: StaffBooking) => void;
  onCancelBooking?: (bookingId: number, cancellationReason?: string | null) => void | Promise<void>;
  onMarkNoShowBooking?: (bookingId: number) => void | Promise<void>;
  editingBooking?: StaffBooking | null;
  onCloseEditBooking?: () => void;
  onSubmitBookingEdit?: (bookingId: number, payload: UpdateBookingPayload) => void | Promise<void>;
  bookingEditError?: string | null;
  onDismissBookingEditError?: () => void;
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
  createModalOpen?: boolean;
  creatingBooking?: boolean;
  bookingCreateError?: string | null;
  createdBookingReceipt?: StaffBooking | null;
  availabilityInvalidationKey?: number;
  onOpenCreateBooking?: () => void;
  onCloseCreateBooking?: () => void;
  onDoneBookingReceipt?: () => void;
  onSubmitCreateBooking?: (payload: CreateBookingPayload) => void | Promise<void>;
  onDismissBookingCreateError?: () => void;
  onRefreshDashboard: () => void;
  refreshingAny: boolean;
  notificationsOpen?: boolean;
  onToggleNotifications?: () => void;
  unreadNotificationsCount?: number;
  notifications?: readonly DashboardNotificationRecord[];
  notificationsUnreadOnly?: boolean;
  notificationTypeFilter?: DashboardNotificationType | "";
  notificationsLoading?: boolean;
  notificationsError?: string | null;
  busyNotificationId?: number | null;
  markingAllNotificationsRead?: boolean;
  inspectingBookingId?: number | null;
  inspectBookingError?: string | null;
  onDismissInspectBookingError?: () => void;
  onToggleNotificationsUnreadOnly?: (val: boolean) => void;
  onNotificationTypeChange?: (val: DashboardNotificationType | "") => void;
  onRefreshNotifications?: () => void;
  onMarkNotificationRead?: (n: DashboardNotificationRecord) => void;
  onMarkAllNotificationsRead?: () => void;
  onInspectNotificationBooking?: (bookingId: number) => void;
  inspectModalOpen?: boolean;
  inspectModalLoading?: boolean;
  inspectModalError?: string | null;
  onRetryInspectModal?: () => void;
  inspectedBooking?: StaffBooking | null;
  onCloseInspectModal?: () => void;
  onJumpToLifecycleFromInspect?: (booking: StaffBooking) => void;
  queueBookings?: readonly StaffBooking[];
  queueTab?: OperationalQueueTab;
  queueLoading?: boolean;
  queueError?: string | null;
  onQueueTabChange?: (tab: OperationalQueueTab) => void;
  onRetryQueue?: () => void;
  ownerFeedbackData?: OwnerFeedbackListResponse | null;
  ownerFeedbackSummary?: OwnerFeedbackSummaryResponse | null;
  ownerFeedbackLoading?: boolean;
  ownerFeedbackError?: string | null;
  ownerFeedbackRatingFilter?: number | null;
  ownerFeedbackDateFrom?: string;
  ownerFeedbackDateTo?: string;
  onOwnerFeedbackRatingFilterChange?: (r: number | null) => void;
  onOwnerFeedbackDateFromChange?: (v: string) => void;
  onOwnerFeedbackDateToChange?: (v: string) => void;
  onOwnerFeedbackResetFilters?: () => void;
  onRefreshOwnerFeedback?: () => void;
  exportingCustomers?: boolean;
  onExportCustomersExcel?: () => void;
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
  onConfirmBooking,
  onEditBooking,
  onCancelBooking,
  onMarkNoShowBooking,
  editingBooking = null,
  onCloseEditBooking,
  onSubmitBookingEdit,
  bookingEditError = null,
  onDismissBookingEditError,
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
  createModalOpen = false,
  creatingBooking = false,
  bookingCreateError = null,
  createdBookingReceipt = null,
  availabilityInvalidationKey = 0,
  onOpenCreateBooking,
  onCloseCreateBooking,
  onDoneBookingReceipt,
  onSubmitCreateBooking,
  onDismissBookingCreateError,
  onRefreshDashboard,
  refreshingAny,
  notificationsOpen = false,
  onToggleNotifications,
  unreadNotificationsCount = 0,
  notifications = [],
  notificationsUnreadOnly = false,
  notificationTypeFilter = "",
  notificationsLoading = false,
  notificationsError = null,
  busyNotificationId = null,
  markingAllNotificationsRead = false,
  inspectingBookingId = null,
  inspectBookingError = null,
  onDismissInspectBookingError,
  onToggleNotificationsUnreadOnly,
  onNotificationTypeChange,
  onRefreshNotifications,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onInspectNotificationBooking,
  inspectModalOpen = false,
  inspectModalLoading = false,
  inspectModalError = null,
  onRetryInspectModal,
  inspectedBooking = null,
  onCloseInspectModal,
  onJumpToLifecycleFromInspect,
  queueBookings = [],
  queueTab = "arrivals",
  queueLoading = false,
  queueError = null,
  onQueueTabChange,
  onRetryQueue,
  ownerFeedbackData = null,
  ownerFeedbackSummary = null,
  ownerFeedbackLoading = false,
  ownerFeedbackError = null,
  ownerFeedbackRatingFilter = null,
  ownerFeedbackDateFrom = "",
  ownerFeedbackDateTo = "",
  onOwnerFeedbackRatingFilterChange,
  onOwnerFeedbackDateFromChange,
  onOwnerFeedbackDateToChange,
  onOwnerFeedbackResetFilters,
  onRefreshOwnerFeedback,
  exportingCustomers = false,
  onExportCustomersExcel,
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
              {onToggleNotifications ? (
                <Button
                  variant={notificationsOpen ? "primary" : "secondary"}
                  size="sm"
                  onClick={onToggleNotifications}
                  aria-expanded={notificationsOpen}
                  aria-label="Toggle manager notifications"
                >
                  <Bell size={15} aria-hidden="true" />
                  <span>Alerts</span>
                  <span
                    className={`badge ${
                      unreadNotificationsCount > 0 ? "badge-warning" : "badge-neutral"
                    }`}
                  >
                    {unreadNotificationsCount}
                  </span>
                </Button>
              ) : null}
              {(scope.isOwner || scope.isBranchManager) &&
              !scope.missingAssignedBranch &&
              onOpenCreateBooking ? (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={onOpenCreateBooking}
                  disabled={creatingBooking}
                >
                  <CalendarPlus size={15} aria-hidden="true" />
                  Create Booking
                </Button>
              ) : null}
              {(scope.isOwner || scope.isBranchManager) &&
              !scope.missingAssignedBranch &&
              onExportCustomersExcel ? (
                <Button
                  variant="gold"
                  size="sm"
                  onClick={onExportCustomersExcel}
                  disabled={scope.missingAssignedBranch || exportingCustomers}
                >
                  <Download size={15} aria-hidden="true" />
                  {exportingCustomers ? "Preparing Excel..." : "Download Customer Excel (.xlsx)"}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                onClick={onRefreshDashboard}
                disabled={scope.missingAssignedBranch || refreshingAny}
              >
                <RefreshCw size={15} aria-hidden="true" />
                {refreshingAny ? "Refreshing..." : "Refresh Dashboard"}
              </Button>
              <ButtonLink to="/manage/rooms" variant="secondary" size="sm">
                Manage Rooms
              </ButtonLink>
              <ButtonLink to="/manage/finance" variant="secondary" size="sm">
                Finance
              </ButtonLink>
              <ButtonLink to="/manage/team" variant="secondary" size="sm">
                Staff &amp; Payroll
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

            {notificationsOpen && onRefreshNotifications && onMarkNotificationRead && onToggleNotificationsUnreadOnly ? (
              <NotificationsPanel
                notifications={notifications}
                unreadCount={unreadNotificationsCount}
                unreadOnly={notificationsUnreadOnly}
                notificationTypeFilter={notificationTypeFilter}
                loading={notificationsLoading}
                error={notificationsError}
                busyNotificationId={busyNotificationId}
                markingAllRead={markingAllNotificationsRead}
                inspectingBookingId={inspectingBookingId}
                inspectError={inspectBookingError}
                onDismissInspectError={onDismissInspectBookingError}
                onToggleUnreadOnly={onToggleNotificationsUnreadOnly}
                onNotificationTypeChange={onNotificationTypeChange}
                onRefresh={onRefreshNotifications}
                onMarkRead={onMarkNotificationRead}
                onMarkAllRead={onMarkAllNotificationsRead}
                onInspectBooking={onInspectNotificationBooking}
              />
            ) : null}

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
                reservedRooms={countReservedAvailableRooms(rooms)}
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

            {/* Operational Queues (Arrivals, Departures, Pending, No-Show) */}
            {onQueueTabChange && onRetryQueue && onSelectBooking ? (
              <OperationalQueuesSection
                bookings={queueBookings}
                activeTab={queueTab}
                loading={queueLoading}
                error={queueError}
                busyBookingId={busyBookingId}
                onTabChange={onQueueTabChange}
                onRetry={onRetryQueue}
                onSelectBooking={onSelectBooking}
                onConfirmBooking={(booking) => {
                  void onConfirmBooking?.(booking.id);
                }}
                onCheckInBooking={(booking) => {
                  void onCheckInBooking?.(booking.id);
                }}
                onCheckOutBooking={(booking) => {
                  void onCheckOutBooking?.(booking.id);
                }}
                onCancelBooking={(booking) => {
                  void onCancelBooking?.(booking.id);
                }}
                onMarkNoShow={(booking) => {
                  void onMarkNoShowBooking?.(booking.id);
                }}
              />
            ) : null}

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
              onConfirm={onConfirmBooking}
              onEdit={onEditBooking}
              onCancel={onCancelBooking}
              onMarkNoShow={onMarkNoShowBooking}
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

        {scope.isOwner && !scope.missingAssignedBranch && onRefreshOwnerFeedback ? (
          <div style={{ marginTop: "var(--space-5)" }}>
            <OwnerFeedbackSection
              feedback={ownerFeedbackData?.feedback ?? []}
              summary={ownerFeedbackSummary ?? ownerFeedbackData?.summary ?? null}
              branches={branches}
              branchFilter={selectedBranchId}
              ratingFilter={ownerFeedbackRatingFilter}
              dateFrom={ownerFeedbackDateFrom}
              dateTo={ownerFeedbackDateTo}
              loading={ownerFeedbackLoading}
              error={ownerFeedbackError}
              onBranchFilterChange={onBranchChange}
              onRatingFilterChange={onOwnerFeedbackRatingFilterChange ?? (() => undefined)}
              onDateFromChange={onOwnerFeedbackDateFromChange ?? (() => undefined)}
              onDateToChange={onOwnerFeedbackDateToChange ?? (() => undefined)}
              onResetFilters={onOwnerFeedbackResetFilters ?? (() => undefined)}
              onRefresh={onRefreshOwnerFeedback}
            />
          </div>
        ) : null}

        <BookingInspectModal
          isOpen={inspectModalOpen || Boolean(inspectedBooking)}
          booking={inspectedBooking}
          loading={inspectModalLoading}
          error={inspectModalError}
          onRetry={onRetryInspectModal}
          bookingPayments={
            bookingPayments && inspectedBooking && bookingPayments.booking_id === inspectedBooking.id
              ? bookingPayments
              : null
          }
          paymentsLoading={bookingPaymentsLoading}
          paymentsError={bookingPaymentsError}
          onClose={onCloseInspectModal ?? (() => {})}
          onJumpToLifecycle={onJumpToLifecycleFromInspect}
        />

        <BookingEditModal
          isOpen={Boolean(editingBooking)}
          booking={editingBooking}
          room={
            editingBooking
              ? rooms.find((room) => room.id === editingBooking.room_id) ?? null
              : null
          }
          scope={scope}
          bookingPayments={
            bookingPayments && editingBooking && bookingPayments.booking_id === editingBooking.id
              ? bookingPayments
              : null
          }
          busyBookingId={busyBookingId}
          serverError={bookingEditError}
          onDismissServerError={onDismissBookingEditError}
          onClose={onCloseEditBooking ?? (() => {})}
          onSubmit={onSubmitBookingEdit ?? (() => {})}
        />

        {(scope.isOwner || scope.isBranchManager) && !scope.missingAssignedBranch ? (
          <StaffBookingCreateModal
            isOpen={createModalOpen}
            scope={scope}
            user={user}
            branches={branches}
            isSubmitting={creatingBooking}
            serverError={bookingCreateError}
            createdBookingReceipt={createdBookingReceipt}
            availabilityInvalidationKey={availabilityInvalidationKey}
            onDismissServerError={onDismissBookingCreateError}
            onClose={onCloseCreateBooking ?? (() => {})}
            onDoneReceipt={onDoneBookingReceipt}
            onSubmit={onSubmitCreateBooking ?? (() => {})}
          />
        ) : null}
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
  const [createModalOpen, setCreateModalOpen] = useState<boolean>(false);
  const [creatingBooking, setCreatingBooking] = useState<boolean>(false);
  const [bookingCreateError, setBookingCreateError] = useState<string | null>(null);
  const [createdBookingReceipt, setCreatedBookingReceipt] = useState<StaffBooking | null>(null);
  const [availabilityInvalidationNonce, setAvailabilityInvalidationNonce] = useState<number>(0);
  const [editingBooking, setEditingBooking] = useState<StaffBooking | null>(null);
  const [bookingEditError, setBookingEditError] = useState<string | null>(null);
  const [busyBookingId, setBusyBookingId] = useState<number | null>(null);
  const [lifecycleSuccess, setLifecycleSuccess] = useState<string | null>(null);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const lifecycleMutationInFlightRef = useRef<number | null>(null);
  const [bookingPaymentsData, setBookingPaymentsData] =
    useState<BookingPaymentsResponse | null>(null);
  const [bookingPaymentsLoading, setBookingPaymentsLoading] = useState<boolean>(false);
  const [bookingPaymentsError, setBookingPaymentsError] = useState<string | null>(null);
  const [bookingPaymentsReloadNonce, setBookingPaymentsReloadNonce] = useState<number>(0);
  const bookingPaymentsReloadNonceRef = useRef<number>(0);
  const bookingPaymentsWaitersRef = useRef<ReloadWaiter[]>([]);
  const isBookingPaymentsMountedRef = useRef<boolean>(true);
  const bookingPaymentsRequestIdRef = useRef<number>(0);
  const lastLoadedPaymentsBookingIdRef = useRef<number | null>(null);
  const [busyPaymentId, setBusyPaymentId] = useState<number | null>(null);
  const [paymentSuccess, setPaymentSuccess] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  // Notifications, Operational Queues, and Owner Feedback states
  const [notificationsOpen, setNotificationsOpen] = useState<boolean>(false);
  const [notificationsUnreadOnly, setNotificationsUnreadOnly] = useState<boolean>(false);
  const [notificationTypeFilter, setNotificationTypeFilter] = useState<DashboardNotificationType | "">("");
  const [busyNotificationId, setBusyNotificationId] = useState<number | null>(null);
  const [markingAllNotificationsRead, setMarkingAllNotificationsRead] = useState<boolean>(false);
  const [inspectingBookingId, setInspectingBookingId] = useState<number | null>(null);
  const [inspectBookingError, setInspectBookingError] = useState<string | null>(null);
  const [inspectedBooking, setInspectedBooking] = useState<StaffBooking | null>(null);
  const [inspectModalOpen, setInspectModalOpen] = useState<boolean>(false);
  const [inspectModalLoading, setInspectModalLoading] = useState<boolean>(false);
  const [inspectModalError, setInspectModalError] = useState<string | null>(null);
  const [inspectModalBookingId, setInspectModalBookingId] = useState<number | null>(null);
  const inspectRequestIdRef = useRef<number>(0);
  const inspectAbortControllerRef = useRef<AbortController | null>(null);
  const [queueTab, setQueueTab] = useState<OperationalQueueTab>("arrivals");
  const [ownerFeedbackRatingFilter, setOwnerFeedbackRatingFilter] = useState<number | null>(null);
  const [ownerFeedbackDateFrom, setOwnerFeedbackDateFrom] = useState<string>("");
  const [ownerFeedbackDateTo, setOwnerFeedbackDateTo] = useState<string>("");
  const [exportingCustomers, setExportingCustomers] = useState<boolean>(false);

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
  const allRoomsState = useTrackedAsyncData<StaffRoom[] | null>(
    (signal) =>
      canLoadDashboard && scope.isOwner ? fetchStaffRooms(undefined, signal) : Promise.resolve(null),
    [canLoadDashboard, scope.isOwner]
  );

  // 3. Scoped rooms (Branch Manager, or Owner inspecting a single branch)
  const needsScopedRoomsFetch =
    canLoadDashboard && (!scope.isOwner || scope.effectiveBranchId !== null);

  const scopedRoomsState = useTrackedAsyncData<StaffRoom[] | null>(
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
  const bookingCountsState = useTrackedAsyncData<OperationsBookingCounts | null>(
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
    ],
    (data) => data?.error ?? null
  );

  // 6. Owner per-branch comparison payment/booking metrics
  const activeBranches = branchesState.data ?? EMPTY_BRANCHES;
  const branchMetricsState = useTrackedAsyncData<Record<number, BranchOperationalMetricsInput>>(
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

  const bookingsState = useTrackedAsyncData<BookingsListResponse | null>(
    (signal) => {
      if (!canLoadDashboard || !bookingsQueryFilters) {
        return Promise.resolve(null);
      }
      return fetchBookings(bookingsQueryFilters, signal);
    },
    [canLoadDashboard, bookingsQueryFilters]
  );

  // 8. Operational queue snapshot (active-window bookings up to 100 in current scope)
  const queueBookingsState = useTrackedAsyncData<BookingsListResponse | null>(
    (signal) =>
      canLoadDashboard
        ? fetchBookings(
            {
              branch_id: scope.effectiveBranchId,
              limit: 100,
              page: 1,
            },
            signal
          )
        : Promise.resolve(null),
    [canLoadDashboard, scope.effectiveBranchId]
  );

  // 9. Manager notifications (unread count + feed when open)
  const unreadNotificationsState = useAsyncData(
    (signal) =>
      canLoadDashboard
        ? fetchUnreadNotificationCount(scope.effectiveBranchId, signal)
        : Promise.resolve(null),
    [canLoadDashboard, scope.effectiveBranchId]
  );

  const notificationsState = useAsyncData(
    (signal) =>
      canLoadDashboard && notificationsOpen
        ? fetchNotifications(
            {
              branch_id: scope.effectiveBranchId,
              is_read: notificationsUnreadOnly ? false : undefined,
              notification_type: notificationTypeFilter,
              limit: 20,
              page: 1,
            },
            signal
          )
        : Promise.resolve(null),
    [canLoadDashboard, notificationsOpen, scope.effectiveBranchId, notificationsUnreadOnly, notificationTypeFilter]
  );

  // Refresh unread count gently on window focus/visibility restore or 60s interval without excessive polling
  useEffect(() => {
    if (!canLoadDashboard) {
      return;
    }
    const refreshAlerts = () => {
      unreadNotificationsState.reload();
      if (notificationsOpen) {
        notificationsState.reload();
      }
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        refreshAlerts();
      }
    };
    const timer = window.setInterval(refreshAlerts, 60_000);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      window.clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [canLoadDashboard, notificationsOpen, unreadNotificationsState, notificationsState]);

  // 10. Owner-only customer feedback overview & listing
  const ownerFeedbackState = useAsyncData<OwnerFeedbackListResponse | null>(
    (signal) =>
      canLoadDashboard && scope.isOwner
        ? fetchOwnerFeedback(
            {
              branch_id: scope.effectiveBranchId,
              rating: ownerFeedbackRatingFilter,
              date_from: ownerFeedbackDateFrom || undefined,
              date_to: ownerFeedbackDateTo || undefined,
              limit: 10,
              page: 1,
            },
            signal
          )
        : Promise.resolve(null),
    [
      canLoadDashboard,
      scope.isOwner,
      scope.effectiveBranchId,
      ownerFeedbackRatingFilter,
      ownerFeedbackDateFrom,
      ownerFeedbackDateTo,
    ]
  );

  const ownerFeedbackSummaryState = useAsyncData<OwnerFeedbackSummaryResponse | null>(
    (signal) =>
      canLoadDashboard && scope.isOwner
        ? fetchOwnerFeedbackSummary(
            {
              branch_id: scope.effectiveBranchId,
              rating: ownerFeedbackRatingFilter,
              date_from: ownerFeedbackDateFrom || undefined,
              date_to: ownerFeedbackDateTo || undefined,
            },
            signal
          )
        : Promise.resolve(null),
    [
      canLoadDashboard,
      scope.isOwner,
      scope.effectiveBranchId,
      ownerFeedbackRatingFilter,
      ownerFeedbackDateFrom,
      ownerFeedbackDateTo,
    ]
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
        `Booking action succeeded on the server, but refreshing live dashboard data failed: ${lifecycleRefreshError}`
      );
    }
  }, [lifecycleSuccess, lifecycleRefreshError]);

  const resolvedSelectedBooking = useMemo(
    () =>
      resolveSelectedBookingWithLiveData(
        selectedBooking,
        bookingsState.data?.bookings,
        activeRoomsList,
        queueBookingsState.data?.bookings
      ),
    [selectedBooking, bookingsState.data, activeRoomsList, queueBookingsState.data]
  );

  useEffect(() => {
    isBookingPaymentsMountedRef.current = true;
    return () => {
      isBookingPaymentsMountedRef.current = false;
      const waiters = bookingPaymentsWaitersRef.current.splice(0);
      for (const waiter of waiters) {
        waiter.resolve();
      }
    };
  }, []);

  // Selected-booking payment history & authoritative balance with stale-response protection
  useEffect(() => {
    const startedNonce = bookingPaymentsReloadNonceRef.current;
    const targetBooking = resolvedSelectedBooking;
    const targetBookingId = targetBooking?.id ?? null;

    if (!canLoadDashboard || !targetBooking || targetBookingId === null) {
      bookingPaymentsRequestIdRef.current += 1;
      lastLoadedPaymentsBookingIdRef.current = null;
      setBookingPaymentsData(null);
      setBookingPaymentsError(null);
      setBookingPaymentsLoading(false);
      settleWaitersForNonce(bookingPaymentsWaitersRef, startedNonce);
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
        settleWaitersForNonce(bookingPaymentsWaitersRef, startedNonce);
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
        settleWaitersForNonce(bookingPaymentsWaitersRef, startedNonce, new Error(message));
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

  const resolvedEditingBooking = useMemo(
    () =>
      resolveSelectedBookingWithLiveData(
        editingBooking,
        bookingsState.data?.bookings ?? null,
        activeRoomsList ?? null,
        queueBookingsState.data?.bookings ?? null
      ),
    [editingBooking, bookingsState.data, activeRoomsList, queueBookingsState.data]
  );

  const resolvedInspectedBooking = useMemo(
    () =>
      resolveSelectedBookingWithLiveData(
        inspectedBooking,
        null,
        activeRoomsList ?? null,
        null
      ),
    [inspectedBooking, activeRoomsList]
  );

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
      setInspectedBooking(null);
      setInspectBookingError(null);
      setInspectingBookingId(null);
      setCreateModalOpen(false);
      setBookingCreateError(null);
      setEditingBooking(null);
      setBookingEditError(null);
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
      bookingPaymentsReloadNonceRef.current += 1;
      setBookingPaymentsReloadNonce((n) => n + 1);
    }
  }, [resolvedSelectedBooking]);

  const reloadBookingPaymentsAsync = useCallback(() => {
    if (!canLoadDashboard || !resolvedSelectedBooking) {
      return Promise.resolve();
    }
    const nextNonce = bookingPaymentsReloadNonceRef.current + 1;
    bookingPaymentsReloadNonceRef.current = nextNonce;
    return new Promise<void>((resolve, reject) => {
      if (!isBookingPaymentsMountedRef.current) {
        resolve();
        return;
      }
      bookingPaymentsWaitersRef.current.push({
        targetNonce: nextNonce,
        resolve,
        reject,
      });
      setBookingPaymentsReloadNonce((n) => n + 1);
    });
  }, [canLoadDashboard, resolvedSelectedBooking]);

  const reloadSyncedRooms = useCallback(async () => {
    const tasks: TrackedReloadTask[] = [];
    if (scope.isOwner) {
      tasks.push({
        label: "Unable to refresh portfolio room data",
        promise: allRoomsState.reloadAsync(),
      });
    }
    if (needsScopedRoomsFetch) {
      tasks.push({
        label: "Unable to refresh live room data",
        promise: scopedRoomsState.reloadAsync(),
      });
    }
    await awaitTrackedReloadTasks(tasks);
  }, [
    scope.isOwner,
    needsScopedRoomsFetch,
    allRoomsState.reloadAsync,
    scopedRoomsState.reloadAsync,
  ]);

  const reloadLifecycleSyncedData = useCallback(async () => {
    const tasks: TrackedReloadTask[] = [
      {
        label: "Unable to refresh booking list",
        promise: bookingsState.reloadAsync(),
      },
      {
        label: "Unable to refresh operational queues",
        promise: queueBookingsState.reloadAsync(),
      },
      {
        label: "Unable to refresh operational booking counts",
        promise: bookingCountsState.reloadAsync(),
      },
    ];
    if (scope.isOwner) {
      tasks.push({
        label: "Unable to refresh portfolio room data",
        promise: allRoomsState.reloadAsync(),
      });
    }
    if (needsScopedRoomsFetch) {
      tasks.push({
        label: "Unable to refresh live room data",
        promise: scopedRoomsState.reloadAsync(),
      });
    }
    if (resolvedSelectedBooking) {
      tasks.push({
        label: "Unable to refresh booking payments",
        promise: reloadBookingPaymentsAsync(),
      });
    }
    if (scope.isOwner) {
      tasks.push({
        label: "Unable to refresh branch comparison metrics",
        promise: branchMetricsState.reloadAsync(),
      });
    }
    unreadNotificationsState.reload();
    if (notificationsOpen) {
      notificationsState.reload();
    }
    setAvailabilityInvalidationNonce((n) => n + 1);
    await awaitTrackedReloadTasks(tasks);
  }, [
    bookingsState.reloadAsync,
    queueBookingsState.reloadAsync,
    bookingCountsState.reloadAsync,
    scope.isOwner,
    allRoomsState.reloadAsync,
    needsScopedRoomsFetch,
    scopedRoomsState.reloadAsync,
    resolvedSelectedBooking,
    reloadBookingPaymentsAsync,
    branchMetricsState.reloadAsync,
    unreadNotificationsState.reload,
    notificationsOpen,
    notificationsState.reload,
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
        reloadRooms: async () => {
          await reloadSyncedRooms();
          bookingsState.reload();
          bookingCountsState.reload();
          if (scope.isOwner) {
            branchMetricsState.reload();
          }
          unreadNotificationsState.reload();
          if (notificationsOpen) {
            notificationsState.reload();
          }
          setAvailabilityInvalidationNonce((n) => n + 1);
        },
      });
    },
    [
      scope,
      activeRoomsList,
      busyRoomId,
      reloadSyncedRooms,
      bookingsState,
      bookingCountsState,
      branchMetricsState,
      unreadNotificationsState,
      notificationsOpen,
      notificationsState,
    ]
  );

  const openBookingInspectionModal = useCallback(
    async (bookingId: number, initialBooking: StaffBooking | null = null) => {
      inspectAbortControllerRef.current?.abort();
      const controller = new AbortController();
      inspectAbortControllerRef.current = controller;
      const requestId = ++inspectRequestIdRef.current;

      setInspectBookingError(null);
      setInspectingBookingId(bookingId);
      setInspectModalBookingId(bookingId);
      setInspectModalOpen(true);
      setInspectModalLoading(true);
      setInspectModalError(null);
      setInspectedBooking(initialBooking);

      if (initialBooking) {
        setSelectedBooking(initialBooking);
        if (initialBooking.id !== lastLoadedPaymentsBookingIdRef.current) {
          bookingPaymentsRequestIdRef.current += 1;
          setBookingPaymentsData(null);
          setBookingPaymentsError(null);
        }
      }

      try {
        const booking = await fetchBooking(bookingId, controller.signal);
        if (controller.signal.aborted || requestId !== inspectRequestIdRef.current) {
          return;
        }
        if (scope.isBranchManager && booking.branch_id !== scope.effectiveBranchId) {
          const deniedMsg = "You can only inspect bookings belonging to your assigned branch.";
          setInspectedBooking(null);
          setInspectBookingError(deniedMsg);
          setInspectModalError(deniedMsg);
          return;
        }
        setSelectedBooking(booking);
        setInspectedBooking(booking);
        setInspectModalError(null);
      } catch (err) {
        if (
          controller.signal.aborted ||
          isAbortError(err) ||
          requestId !== inspectRequestIdRef.current
        ) {
          return;
        }
        const message = extractErrorMessage(
          err,
          `Unable to retrieve booking #${bookingId}. Please verify access or retry.`
        );
        setInspectBookingError(message);
        setInspectModalError(message);
      } finally {
        if (requestId === inspectRequestIdRef.current) {
          setInspectModalLoading(false);
          setInspectingBookingId(null);
        }
      }
    },
    [scope.isBranchManager, scope.effectiveBranchId]
  );

  useEffect(() => {
    return () => {
      inspectAbortControllerRef.current?.abort();
    };
  }, []);

  const handleSelectBooking = useCallback(
    (booking: StaffBooking) => {
      setLifecycleSuccess(null);
      setLifecycleError(null);
      setEditingBooking(null);
      setBookingEditError(null);
      setPaymentSuccess(null);
      setPaymentError(null);
      void openBookingInspectionModal(booking.id, booking);
    },
    [openBookingInspectionModal]
  );

  const handleClearSelectedBooking = useCallback(() => {
    bookingPaymentsRequestIdRef.current += 1;
    lastLoadedPaymentsBookingIdRef.current = null;
    setSelectedBooking(null);
    setEditingBooking(null);
    setBookingEditError(null);
    setBookingPaymentsData(null);
    setBookingPaymentsError(null);
    setPaymentSuccess(null);
    setPaymentError(null);
  }, []);

  const runLifecycleTransition = useCallback(
    async (
      bookingId: number,
      action: BookingLifecycleActionKind,
      cancellationReason?: string | null
    ) => {
      const updated = await executeBookingLifecycleAction({
        bookingId,
        action,
        cancellationReason,
        scope,
        booking: resolvedSelectedBooking,
        bookings: [
          ...(bookingsState.data?.bookings ?? []),
          ...(queueBookingsState.data?.bookings ?? []),
        ],
        busyBookingId,
        inFlightRef: lifecycleMutationInFlightRef,
        setBusyBookingId,
        setSuccessMessage: setLifecycleSuccess,
        setErrorMessage: setLifecycleError,
        reloadData: reloadLifecycleSyncedData,
        onBookingUpdated: setSelectedBooking,
      });
      if (updated) {
        setEditingBooking(null);
        setBookingEditError(null);
      }
    },
    [scope, resolvedSelectedBooking, bookingsState.data, queueBookingsState.data, busyBookingId, reloadLifecycleSyncedData]
  );

  const handleConfirmBooking = useCallback(
    async (bookingId: number) => runLifecycleTransition(bookingId, "confirm"),
    [runLifecycleTransition]
  );

  const handleCheckInBooking = useCallback(
    async (bookingId: number) => runLifecycleTransition(bookingId, "check_in"),
    [runLifecycleTransition]
  );

  const handleCheckOutBooking = useCallback(
    async (bookingId: number) => runLifecycleTransition(bookingId, "check_out"),
    [runLifecycleTransition]
  );

  const handleCancelBooking = useCallback(
    async (bookingId: number, cancellationReason?: string | null) =>
      runLifecycleTransition(bookingId, "cancel", cancellationReason),
    [runLifecycleTransition]
  );

  const handleMarkNoShowBooking = useCallback(
    async (bookingId: number) => runLifecycleTransition(bookingId, "no_show"),
    [runLifecycleTransition]
  );

  const handleEditBookingClick = useCallback(
    (booking: StaffBooking) => {
      const editBlockReason = getEditBookingBlockReason(booking, scope);
      if (editBlockReason) {
        setLifecycleSuccess(null);
        setLifecycleError(editBlockReason);
        setEditingBooking(null);
        setBookingEditError(null);
        return;
      }
      setBookingEditError(null);
      setEditingBooking(booking);
    },
    [scope]
  );

  const handleUpdateBooking = useCallback(
    async (bookingId: number, payload: UpdateBookingPayload) => {
      const result = await executeUpdateStaffBooking({
        bookingId,
        payload,
        scope,
        booking: resolvedEditingBooking ?? resolvedSelectedBooking,
        bookings: bookingsState.data?.bookings ?? [],
        busyBookingId,
        inFlightRef: lifecycleMutationInFlightRef,
        setBusyBookingId,
        setSuccessMessage: setLifecycleSuccess,
        setErrorMessage: setLifecycleError,
        setModalErrorMessage: setBookingEditError,
        reloadData: reloadLifecycleSyncedData,
        onBookingUpdated: (updatedBooking) => {
          setSelectedBooking(updatedBooking);
          setEditingBooking((prev) => (prev?.id === updatedBooking.id ? updatedBooking : prev));
        },
      });
      if (result?.refreshed) {
        setEditingBooking(null);
        setBookingEditError(null);
      }
    },
    [
      scope,
      resolvedEditingBooking,
      resolvedSelectedBooking,
      bookingsState.data,
      busyBookingId,
      reloadLifecycleSyncedData,
    ]
  );

  const handleOpenCreateBooking = useCallback(() => {
    if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
      return;
    }
    setBookingCreateError(null);
    setCreatedBookingReceipt(null);
    setCreateModalOpen(true);
  }, [scope.isOwner, scope.isBranchManager, scope.missingAssignedBranch]);

  const handleCloseCreateBooking = useCallback(() => {
    if (creatingBooking) {
      return;
    }
    setCreateModalOpen(false);
    setCreatedBookingReceipt(null);
    setBookingCreateError(null);
  }, [creatingBooking]);

  const handleCreateBooking = useCallback(
    async (payload: CreateBookingPayload) => {
      const result = await executeCreateStaffBooking({
        payload,
        scope,
        busyBookingId,
        isCreating: creatingBooking,
        inFlightRef: lifecycleMutationInFlightRef,
        setCreating: setCreatingBooking,
        setSuccessMessage: setLifecycleSuccess,
        setErrorMessage: setLifecycleError,
        setModalErrorMessage: setBookingCreateError,
        onAvailabilityConflict: () => {
          setAvailabilityInvalidationNonce((n) => n + 1);
        },
        reloadData: reloadLifecycleSyncedData,
        onBookingCreated: (createdBooking) => {
          setEditingBooking(null);
          setBookingEditError(null);
          setPaymentSuccess(null);
          setPaymentError(null);
          bookingPaymentsRequestIdRef.current += 1;
          lastLoadedPaymentsBookingIdRef.current = null;
          setBookingPaymentsData(null);
          setBookingPaymentsError(null);
          setSelectedBooking(createdBooking);
        },
      });
      if (result !== null) {
        setBookingCreateError(null);
        setCreatedBookingReceipt(result.booking);
      }
    },
    [scope, busyBookingId, creatingBooking, reloadLifecycleSyncedData]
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
        (next.cancellation_initiator ?? "") !== (filters.cancellation_initiator ?? "") ||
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
    queueBookingsState.reload();
    unreadNotificationsState.reload();
    if (notificationsOpen) {
      notificationsState.reload();
    }
    if (scope.isOwner) {
      ownerFeedbackState.reload();
      ownerFeedbackSummaryState.reload();
    }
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
    queueBookingsState,
    unreadNotificationsState,
    notificationsOpen,
    notificationsState,
    ownerFeedbackState,
    ownerFeedbackSummaryState,
    reloadBookingPayments,
  ]);

  const handleMarkNotificationRead = useCallback(
    async (notification: DashboardNotificationRecord) => {
      if (notification.is_read || busyNotificationId === notification.id) {
        return;
      }
      setBusyNotificationId(notification.id);
      try {
        await markNotificationRead(notification.id);
        unreadNotificationsState.reload();
        notificationsState.reload();
      } finally {
        setBusyNotificationId(null);
      }
    },
    [busyNotificationId, unreadNotificationsState, notificationsState]
  );

  const handleMarkAllNotificationsRead = useCallback(async () => {
    if (markingAllNotificationsRead) {
      return;
    }
    setMarkingAllNotificationsRead(true);
    try {
      await markAllNotificationsRead(scope.effectiveBranchId);
      unreadNotificationsState.reload();
      notificationsState.reload();
    } finally {
      setMarkingAllNotificationsRead(false);
    }
  }, [markingAllNotificationsRead, scope.effectiveBranchId, unreadNotificationsState, notificationsState]);

  const handleInspectNotificationBooking = useCallback(
    async (bookingId: number) => {
      await openBookingInspectionModal(bookingId, null);
    },
    [openBookingInspectionModal]
  );

  const handleRetryInspectModal = useCallback(() => {
    if (inspectModalBookingId !== null) {
      void openBookingInspectionModal(inspectModalBookingId, inspectedBooking);
    }
  }, [inspectModalBookingId, inspectedBooking, openBookingInspectionModal]);

  const handleCloseInspectModal = useCallback(() => {
    inspectAbortControllerRef.current?.abort();
    inspectAbortControllerRef.current = null;
    inspectRequestIdRef.current += 1;
    setInspectModalOpen(false);
    setInspectModalLoading(false);
    setInspectModalError(null);
    setInspectModalBookingId(null);
    setInspectingBookingId(null);
    setInspectedBooking(null);
  }, []);

  const handleJumpToLifecycleFromInspect = useCallback(
    (booking: StaffBooking) => {
      setSelectedBooking(booking);
      handleCloseInspectModal();
      if (typeof document !== "undefined") {
        window.requestAnimationFrame(() => {
          const target = document.getElementById("ops-booking-lifecycle");
          target?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
    },
    [handleCloseInspectModal]
  );

  const refreshingAny =
    branchesState.loading ||
    allRoomsState.loading ||
    scopedRoomsState.loading ||
    paymentSummaryState.loading ||
    bookingCountsState.loading ||
    branchMetricsState.loading ||
    bookingsState.loading ||
    bookingPaymentsLoading;

  const handleExportCustomersExcel = useCallback(async () => {
    if ((!scope.isOwner && !scope.isBranchManager) || scope.missingAssignedBranch) {
      return;
    }
    const targetBranchId = scope.isBranchManager ? scope.effectiveBranchId : selectedBranchId;
    setExportingCustomers(true);
    setLifecycleError(null);
    setLifecycleSuccess(null);
    try {
      const blob = await downloadCustomersExcelExport(targetBranchId);
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = targetBranchId
        ? `hotelhgrand-customers-branch-${targetBranchId}.xlsx`
        : "hotelhgrand-customers-export.xlsx";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      setLifecycleSuccess("Customer & booking Excel workbook (.xlsx) downloaded.");
    } catch (err) {
      setLifecycleError(
        err instanceof Error && err.message
          ? err.message
          : "Unable to export customer records to Excel."
      );
    } finally {
      setExportingCustomers(false);
    }
  }, [scope.isOwner, scope.isBranchManager, scope.missingAssignedBranch, scope.effectiveBranchId, selectedBranchId]);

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
      onConfirmBooking={handleConfirmBooking}
      onEditBooking={handleEditBookingClick}
      onCancelBooking={handleCancelBooking}
      onMarkNoShowBooking={handleMarkNoShowBooking}
      editingBooking={resolvedEditingBooking}
      onCloseEditBooking={() => {
        setEditingBooking(null);
        setBookingEditError(null);
      }}
      onSubmitBookingEdit={handleUpdateBooking}
      bookingEditError={bookingEditError}
      onDismissBookingEditError={() => setBookingEditError(null)}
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
      createModalOpen={createModalOpen}
      creatingBooking={creatingBooking}
      bookingCreateError={bookingCreateError}
      createdBookingReceipt={createdBookingReceipt}
      availabilityInvalidationKey={availabilityInvalidationNonce}
      onOpenCreateBooking={handleOpenCreateBooking}
      onCloseCreateBooking={handleCloseCreateBooking}
      onDoneBookingReceipt={() => {
        setCreatedBookingReceipt(null);
        setCreateModalOpen(false);
      }}
      onSubmitCreateBooking={handleCreateBooking}
      onDismissBookingCreateError={() => setBookingCreateError(null)}
      onRefreshDashboard={handleRefreshDashboard}
      refreshingAny={refreshingAny}
      notificationsOpen={notificationsOpen}
      onToggleNotifications={() => setNotificationsOpen((prev) => !prev)}
      unreadNotificationsCount={
        unreadNotificationsState.data?.unread_count ??
        notificationsState.data?.unread_count ??
        0
      }
      notifications={notificationsState.data?.notifications ?? []}
      notificationsUnreadOnly={notificationsUnreadOnly}
      notificationTypeFilter={notificationTypeFilter}
      notificationsLoading={notificationsState.loading}
      notificationsError={notificationsState.error}
      busyNotificationId={busyNotificationId}
      markingAllNotificationsRead={markingAllNotificationsRead}
      inspectingBookingId={inspectingBookingId}
      inspectBookingError={inspectBookingError}
      onDismissInspectBookingError={() => setInspectBookingError(null)}
      onToggleNotificationsUnreadOnly={setNotificationsUnreadOnly}
      onNotificationTypeChange={setNotificationTypeFilter}
      onRefreshNotifications={() => {
        unreadNotificationsState.reload();
        notificationsState.reload();
      }}
      onMarkNotificationRead={(n) => {
        void handleMarkNotificationRead(n);
      }}
      onMarkAllNotificationsRead={() => {
        void handleMarkAllNotificationsRead();
      }}
      onInspectNotificationBooking={(bookingId) => {
        void handleInspectNotificationBooking(bookingId);
      }}
      inspectModalOpen={inspectModalOpen}
      inspectModalLoading={inspectModalLoading}
      inspectModalError={inspectModalError}
      onRetryInspectModal={handleRetryInspectModal}
      inspectedBooking={resolvedInspectedBooking}
      onCloseInspectModal={handleCloseInspectModal}
      onJumpToLifecycleFromInspect={handleJumpToLifecycleFromInspect}
      queueBookings={queueBookingsState.data?.bookings ?? []}
      queueTab={queueTab}
      queueLoading={queueBookingsState.loading}
      queueError={queueBookingsState.error}
      onQueueTabChange={setQueueTab}
      onRetryQueue={queueBookingsState.reload}
      ownerFeedbackData={ownerFeedbackState.data}
      ownerFeedbackSummary={ownerFeedbackSummaryState.data}
      ownerFeedbackLoading={ownerFeedbackState.loading || ownerFeedbackSummaryState.loading}
      ownerFeedbackError={ownerFeedbackState.error ?? ownerFeedbackSummaryState.error}
      ownerFeedbackRatingFilter={ownerFeedbackRatingFilter}
      ownerFeedbackDateFrom={ownerFeedbackDateFrom}
      ownerFeedbackDateTo={ownerFeedbackDateTo}
      onOwnerFeedbackRatingFilterChange={setOwnerFeedbackRatingFilter}
      onOwnerFeedbackDateFromChange={setOwnerFeedbackDateFrom}
      onOwnerFeedbackDateToChange={setOwnerFeedbackDateTo}
      onOwnerFeedbackResetFilters={() => {
        setOwnerFeedbackRatingFilter(null);
        setOwnerFeedbackDateFrom("");
        setOwnerFeedbackDateTo("");
      }}
      onRefreshOwnerFeedback={() => {
        ownerFeedbackState.reload();
        ownerFeedbackSummaryState.reload();
      }}
      exportingCustomers={exportingCustomers}
      onExportCustomersExcel={
        (scope.isOwner || scope.isBranchManager) && !scope.missingAssignedBranch
          ? () => {
              void handleExportCustomersExcel();
            }
          : undefined
      }
    />
  );
}
