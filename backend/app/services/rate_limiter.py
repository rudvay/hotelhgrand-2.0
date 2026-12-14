from collections import OrderedDict, deque
import math
import threading
import time

DEFAULT_RATE_LIMIT_MAX_BUCKETS = 20000
DEFAULT_RATE_LIMIT_SWEEP_INTERVAL = 128
DEFAULT_RATE_LIMIT_MAX_EVENTS_PER_BUCKET = 1000


class RateLimiterError(RuntimeError):
    """Raised when rate-limiter configuration or state evaluation cannot guarantee safety."""


class _BucketState:
    __slots__ = ("timestamps", "expires_at")

    def __init__(self, expires_at: float) -> None:
        self.timestamps: deque[float] = deque()
        self.expires_at: float = expires_at


class InMemorySlidingWindowLimiter:
    """Thread-safe bounded sliding-window rate limiter stored per Flask application instance.

    Note: This limiter is intentionally single-process and stores state in Python memory.
    Single-process deployments (such as one Waitress process) are supported directly;
    multi-worker or multi-instance deployments require a shared rate-limit backend
    (for example Redis) to share counters across worker processes.
    """

    def __init__(
        self,
        *,
        max_buckets: int = DEFAULT_RATE_LIMIT_MAX_BUCKETS,
        sweep_interval_ops: int = DEFAULT_RATE_LIMIT_SWEEP_INTERVAL,
        max_events_per_bucket: int = DEFAULT_RATE_LIMIT_MAX_EVENTS_PER_BUCKET,
    ) -> None:
        if isinstance(max_buckets, bool) or not isinstance(max_buckets, int) or max_buckets < 1:
            raise RateLimiterError("max_buckets must be a positive integer.")
        if (
            isinstance(sweep_interval_ops, bool)
            or not isinstance(sweep_interval_ops, int)
            or sweep_interval_ops < 1
        ):
            raise RateLimiterError("sweep_interval_ops must be a positive integer.")
        if (
            isinstance(max_events_per_bucket, bool)
            or not isinstance(max_events_per_bucket, int)
            or max_events_per_bucket < 1
        ):
            raise RateLimiterError("max_events_per_bucket must be a positive integer.")

        self._lock = threading.Lock()
        self._max_buckets = max_buckets
        self._sweep_interval_ops = sweep_interval_ops
        self._max_events_per_bucket = max_events_per_bucket
        self._op_count = 0
        self._events: OrderedDict[str, _BucketState] = OrderedDict()

    @property
    def max_buckets(self) -> int:
        return self._max_buckets

    def bucket_count(self) -> int:
        """Return the current number of tracked buckets."""
        with self._lock:
            return len(self._events)

    def _prune_locked(self, bucket: deque[float], cutoff: float) -> None:
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

    def _validate_keys_locked(self, keys: list[tuple[str, int, int]]) -> None:
        if not isinstance(keys, list):
            raise RateLimiterError("Rate-limit keys must be provided as a list.")
        for item in keys:
            if not isinstance(item, tuple) or len(item) != 3:
                raise RateLimiterError("Each rate-limit bucket must be a 3-tuple.")
            key, max_requests, window_seconds = item
            if not isinstance(key, str) or not key.strip():
                raise RateLimiterError("Rate-limit bucket key must be a non-empty string.")
            if (
                isinstance(max_requests, bool)
                or not isinstance(max_requests, int)
                or max_requests < 1
            ):
                raise RateLimiterError("Rate-limit max_requests must be a positive integer.")
            if (
                isinstance(window_seconds, bool)
                or not isinstance(window_seconds, int)
                or window_seconds < 1
            ):
                raise RateLimiterError("Rate-limit window_seconds must be a positive integer.")

    def _sweep_expired_locked(self, now: float) -> int:
        expired_keys = [
            key
            for key, state in self._events.items()
            if state.expires_at <= now or not state.timestamps
        ]
        for key in expired_keys:
            self._events.pop(key, None)
        return len(expired_keys)

    def _maybe_sweep_locked(self, now: float) -> None:
        self._op_count += 1
        if self._op_count >= self._sweep_interval_ops:
            self._op_count = 0
            self._sweep_expired_locked(now)

    def _check_capacity_locked(self, keys: list[tuple[str, int, int]], now: float) -> int:
        missing_new_keys = sum(1 for key, _m, _w in keys if key not in self._events)
        if missing_new_keys == 0:
            return 0
        if len(self._events) + missing_new_keys <= self._max_buckets:
            return 0

        self._sweep_expired_locked(now)
        if len(self._events) + missing_new_keys <= self._max_buckets:
            return 0

        soonest_expiry = min(
            (state.expires_at for state in self._events.values()),
            default=now + 1.0,
        )
        return max(1, int(math.ceil(soonest_expiry - now)))

    def _evaluate_locked(
        self,
        keys: list[tuple[str, int, int]],
        now: float,
    ) -> int:
        """Prune expired entries and return worst retry-after seconds (>0 if blocked)."""
        worst_retry_after = 0
        for key, max_requests, window_seconds in keys:
            state = self._events.get(key)
            if state is None:
                continue
            cutoff = now - window_seconds
            self._prune_locked(state.timestamps, cutoff)
            if not state.timestamps:
                self._events.pop(key, None)
                continue
            self._events.move_to_end(key)
            if len(state.timestamps) >= max_requests:
                oldest = state.timestamps[0]
                retry_after = max(1, int(math.ceil((oldest + window_seconds) - now)))
                if retry_after > worst_retry_after:
                    worst_retry_after = retry_after
        return worst_retry_after

    def _record_locked(
        self,
        keys: list[tuple[str, int, int]],
        now: float,
    ) -> None:
        for key, max_requests, window_seconds in keys:
            target_expiry = now + window_seconds
            state = self._events.get(key)
            if state is None:
                state = _BucketState(target_expiry)
                self._events[key] = state
            else:
                if target_expiry > state.expires_at:
                    state.expires_at = target_expiry
                self._events.move_to_end(key)

            self._prune_locked(state.timestamps, now - window_seconds)
            cap = max(max_requests, min(self._max_events_per_bucket, max_requests))
            cap = min(cap, self._max_events_per_bucket)
            while len(state.timestamps) >= cap:
                state.timestamps.popleft()
            state.timestamps.append(now)

    def sweep_expired(self, *, now_monotonic: float | None = None) -> int:
        """Remove all expired buckets and return the count of removed keys."""
        now = time.monotonic() if now_monotonic is None else now_monotonic
        with self._lock:
            return self._sweep_expired_locked(now)

    def is_allowed(
        self,
        keys: list[tuple[str, int, int]],
        *,
        now_monotonic: float | None = None,
    ) -> tuple[bool, int]:
        """Check whether all buckets are currently below their limits without recording."""
        now = time.monotonic() if now_monotonic is None else now_monotonic
        with self._lock:
            self._validate_keys_locked(keys)
            self._maybe_sweep_locked(now)
            worst_retry_after = self._evaluate_locked(keys, now)
            if worst_retry_after > 0:
                return False, worst_retry_after
            capacity_retry = self._check_capacity_locked(keys, now)
            if capacity_retry > 0:
                return False, capacity_retry
            return True, 0

    def record(
        self,
        keys: list[tuple[str, int, int]],
        *,
        now_monotonic: float | None = None,
    ) -> None:
        """Record an event hit across the provided rate-limit buckets."""
        now = time.monotonic() if now_monotonic is None else now_monotonic
        with self._lock:
            self._validate_keys_locked(keys)
            self._maybe_sweep_locked(now)
            capacity_retry = self._check_capacity_locked(keys, now)
            if capacity_retry > 0:
                raise RateLimiterError("Rate-limiter storage capacity exceeded.")
            self._record_locked(keys, now)

    def clear(self, bucket_keys: list[str]) -> None:
        """Clear specific rate-limit bucket keys (for example after successful login)."""
        with self._lock:
            for key in bucket_keys:
                self._events.pop(key, None)

    def check_and_record(
        self,
        keys: list[tuple[str, int, int]],
        *,
        now_monotonic: float | None = None,
    ) -> tuple[bool, int]:
        """Atomically evaluate and record hits across one or more rate-limit buckets.

        Each entry in ``keys`` is ``(bucket_key, max_requests, window_seconds)``.
        Returns ``(allowed, retry_after_seconds)``. If any bucket exceeds its limit
        or bounded storage is saturated, no buckets are incremented.
        """
        now = time.monotonic() if now_monotonic is None else now_monotonic
        with self._lock:
            self._validate_keys_locked(keys)
            self._maybe_sweep_locked(now)
            worst_retry_after = self._evaluate_locked(keys, now)
            if worst_retry_after > 0:
                return False, worst_retry_after
            capacity_retry = self._check_capacity_locked(keys, now)
            if capacity_retry > 0:
                return False, capacity_retry

            self._record_locked(keys, now)
            return True, 0

    def reset(self) -> None:
        """Clear all recorded rate-limit windows."""
        with self._lock:
            self._events.clear()
            self._op_count = 0
