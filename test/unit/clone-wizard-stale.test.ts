import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { PrimerDesignResult, SequenceDocument } from "@ove/contracts";
import { CloneWizardPanel } from "../../src/renderer/tools/CloneWizardPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// BamHI (GGATCC) and EcoRI (GAATTC) occur once each, so both are offered as sites.
const vector: SequenceDocument = {
  name: "test vector",
  circular: true,
  sequence: `${"ACGT".repeat(60)}GGATCC${"ACGT".repeat(20)}GAATTC${"ACGT".repeat(60)}`
};
const insert = "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGT";

/**
 * The editor keeps working while the panel is open: its shortcuts still reach it, so the
 * sequence everything here was worked out from can change behind the panel.
 */
describe("the Clone Wizard when the open sequence changes behind it", () => {
  let container: HTMLElement;
  let root: Root;
  let openClone: Mock<(document: SequenceDocument, notices: string[]) => Promise<void>>;
  let current: SequenceDocument;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    openClone = vi.fn(async () => undefined) as typeof openClone;
    current = vector;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const query = <T extends Element>(selector: string): T | null => container.querySelector<T>(selector);
  const button = (label: string | RegExp): HTMLButtonElement => {
    const found = [...container.querySelectorAll("button")].find(({ textContent }) =>
      typeof label === "string" ? textContent?.trim() === label : label.test(textContent ?? "")
    );
    if (!found) throw new Error(`No button ${String(label)}`);
    return found;
  };
  const click = (element: HTMLElement): void => void act(() => element.click());
  const step = (name: string): void => click(button(new RegExp(`${name}$`)));
  const status = (): string => query(".toolStatus[aria-live]")?.textContent ?? "";

  function choose(label: string, enzyme: string): void {
    const select = query<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    const option = [...select.options].find(({ value }) => value.startsWith(`${enzyme}#`));
    act(() => {
      select.value = option!.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  function setUp(): void {
    act(() => root.render(createElement(CloneWizardPanel, {
      document: vector,
      getDocument: () => current,
      close: () => undefined,
      designPrimers: async () => ({}) as PrimerDesignResult,
      openClone
    })));
    choose("Upstream site", "BamHI");
    choose("Downstream site", "EcoRI");
    step("Insert");
    const textarea = query<HTMLTextAreaElement>('[data-testid="clone-insert"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(textarea, insert);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    step("Primers");
    step("Clone");
  }

  it("hands over the result while the sequence is the one it read", async () => {
    setUp();
    await act(async () => void button(/^Open .* in a New Window$|^Create Clone$/).click());
    expect(openClone).toHaveBeenCalledTimes(1);
  });

  it("refuses once the bases have changed, instead of handing over an outdated result", async () => {
    setUp();
    current = { ...vector, sequence: `AAAA${vector.sequence!}` };
    await act(async () => void button(/^Open .* in a New Window$|^Create Clone$/).click());
    expect(openClone).not.toHaveBeenCalled();
    expect(status()).toContain("changed while this panel was open");
  });

  it("refuses once the topology has changed", async () => {
    setUp();
    current = { ...vector, circular: false };
    await act(async () => void button(/^Open .* in a New Window$|^Create Clone$/).click());
    expect(openClone).not.toHaveBeenCalled();
    expect(status()).toContain("changed while this panel was open");
  });
});
