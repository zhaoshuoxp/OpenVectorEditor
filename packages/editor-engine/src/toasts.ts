/**
 * How long a toast stays on screen.
 *
 * OVE leaves warnings and errors up for a full minute and everything else for Blueprint's five
 * seconds, which keeps a coloured box over the top of the editor long after it has been read.
 * The existing functions are wrapped rather than replaced, so the toasts still look and behave
 * as OVE renders them and a caller can still ask for a different time.
 */

export interface ToastOptions {
  timeout?: number;
}

type Toast = (message: string, options?: ToastOptions) => unknown;
type Toastr = Record<string, Toast | undefined>;

/** Long enough to read the message, short enough to get out of the way. */
export const TOAST_TIMEOUTS: Record<string, number> = {
  success: 3_000,
  info: 4_000,
  default: 4_000,
  warning: 6_000,
  error: 10_000
};

/** Returns the levels it shortened, so a caller can see whether OVE had loaded yet. */
export function shortenToasts(target: unknown = (globalThis as { toastr?: unknown }).toastr): string[] {
  if (!target || typeof target !== "object") return [];
  const toastr = target as Toastr;
  const shortened: string[] = [];
  for (const [level, timeout] of Object.entries(TOAST_TIMEOUTS)) {
    const original = toastr[level];
    if (typeof original !== "function") continue;
    toastr[level] = (message: string, options?: ToastOptions) =>
      original(message, { timeout, ...options });
    shortened.push(level);
  }
  return shortened;
}
