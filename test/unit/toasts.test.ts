import { describe, expect, it, vi } from "vitest";
import { shortenToasts, TOAST_TIMEOUTS } from "../../packages/editor-engine/src/toasts";

describe("toast timeouts", () => {
  it("gives every level a time of its own", () => {
    const calls: Array<[string, string, unknown]> = [];
    const toastr: Record<string, unknown> = {};
    for (const level of Object.keys(TOAST_TIMEOUTS)) {
      toastr[level] = (message: string, options?: unknown) => calls.push([level, message, options]);
    }

    expect(shortenToasts(toastr).sort()).toEqual(Object.keys(TOAST_TIMEOUTS).sort());
    for (const level of Object.keys(TOAST_TIMEOUTS)) {
      (toastr[level] as (message: string) => void)("hello");
    }
    expect(calls.map(([level, , options]) => [level, (options as { timeout: number }).timeout]))
      .toEqual(Object.entries(TOAST_TIMEOUTS));
  });

  it("keeps a time the caller asked for", () => {
    const warning = vi.fn();
    const toastr = { warning };
    shortenToasts(toastr);
    toastr.warning("slow down", { timeout: 60_000 });
    expect(warning).toHaveBeenCalledWith("slow down", { timeout: 60_000 });
  });

  it("errors stay up longest, successes shortest", () => {
    expect(TOAST_TIMEOUTS.error).toBeGreaterThan(TOAST_TIMEOUTS.warning!);
    expect(TOAST_TIMEOUTS.warning).toBeGreaterThan(TOAST_TIMEOUTS.success!);
    // OVE's own default for a warning is a full minute.
    expect(TOAST_TIMEOUTS.error).toBeLessThan(60_000);
  });

  it("does nothing when OVE has not installed its toasts", () => {
    expect(shortenToasts(undefined)).toEqual([]);
    expect(shortenToasts({})).toEqual([]);
    expect(shortenToasts({ warning: "not a function" })).toEqual([]);
  });
});
