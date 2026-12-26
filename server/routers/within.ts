/**
 * A signal that stops at the deadline, or after `ms` if that's sooner. It does what AbortSignal.any does with
 * AbortSignal.timeout, but older versions of Node 22 can lose that timeout when they free memory, so it never stops.
 */
export function within(deadline: AbortSignal, ms: number): AbortSignal {
  if (deadline.aborted) return deadline;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new DOMException("Timed out", "TimeoutError")), ms).unref();
  deadline.addEventListener("abort", () => (clearTimeout(timer), stop.abort(deadline.reason)), { once: true });
  return stop.signal;
}
