import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { PrimerDesignRequest, PrimerDesignResult, SequenceDocument } from "@ove/contracts";
import { CloneWizardPanel } from "../../src/renderer/tools/CloneWizardPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// BamHI (GGATCC) and EcoRI (GAATTC) occur once each, so both are offered as clean cut sites.
const vector: SequenceDocument = {
  name: "test vector",
  circular: true,
  sequence: `${"ACGT".repeat(60)}GGATCC${"ACGT".repeat(20)}GAATTC${"ACGT".repeat(60)}`
};
const insert = "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGT";
const otherInsert = "ATGAGTAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATG";

const noPrimer3Pair: PrimerDesignResult = {
  values: {},
  results: [],
  explain: {},
  binaryPath: "primer3_core",
  primer3Input: "",
  stderr: "",
  rawOutput: ""
};

interface Pending {
  request: PrimerDesignRequest;
  resolve(result: PrimerDesignResult): void;
  reject(error: Error): void;
}

describe("Clone Wizard primer design while Primer3 is running", () => {
  let container: HTMLElement;
  let root: Root;
  let pending: Pending[];
  let designPrimers: Mock<(request: PrimerDesignRequest) => Promise<PrimerDesignResult>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    pending = [];
    designPrimers = vi.fn((request: PrimerDesignRequest) =>
      new Promise<PrimerDesignResult>((resolve, reject) => pending.push({ request, resolve, reject }))
    ) as typeof designPrimers;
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
  const primersShown = (): boolean => query('[data-testid="primer-results"]') !== null;
  const status = (): string => query(".toolStatus[aria-live]")?.textContent ?? "";

  function type(element: HTMLTextAreaElement | HTMLInputElement, value: string): void {
    // React ignores a plain assignment to value; the prototype's setter is what it listens for.
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")!.set!;
    act(() => {
      setter.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function choose(label: string, enzyme: string): void {
    const select = query<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    const option = [...select.options].find(({ value }) => value.startsWith(`${enzyme}#`));
    expect(option, `${enzyme} is offered as a site`).toBeDefined();
    act(() => {
      select.value = option!.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  /** Opens the panel with both sites and an insert chosen, on the Primers step, ready to design. */
  function setUp(): void {
    act(() => root.render(createElement(CloneWizardPanel, {
      document: vector,
      close: () => undefined,
      designPrimers,
      openClone: async () => undefined
    })));
    choose("Upstream site", "BamHI");
    choose("Downstream site", "EcoRI");
    step("Insert");
    type(query<HTMLTextAreaElement>('[data-testid="clone-insert"]')!, insert);
    step("Primers");
  }

  const design = (): void => click(button("Design Primers"));
  const finish = async (result: PrimerDesignResult = noPrimer3Pair): Promise<void> => {
    await act(async () => {
      pending.shift()!.resolve(result);
    });
  };

  it("shows the primers of a design that nothing interrupted", async () => {
    setUp();
    design();
    expect(designPrimers).toHaveBeenCalledTimes(1);
    expect(button(/Designing/).disabled).toBe(true);
    await finish();
    expect(primersShown()).toBe(true);
    expect(status()).toMatch(/Designed a primer pair/);
    expect(button("Design Primers").disabled).toBe(false);
  });

  it("does not ask Primer3 about an insert shorter than it can design from", async () => {
    setUp();
    step("Insert");
    type(query<HTMLTextAreaElement>('[data-testid="clone-insert"]')!, "ATGGCTAGCAAAGG");
    step("Primers");
    design();
    // Nothing is outstanding: the regions were chosen by melting temperature at once.
    expect(designPrimers).not.toHaveBeenCalled();
    expect(button("Design Primers").disabled).toBe(false);
    expect(primersShown()).toBe(true);
    expect(container.textContent).toMatch(/shorter than the 20 Primer3 needs/);
  });

  it("does not ask Primer3 for primers longer than it can make", async () => {
    setUp();
    type(query<HTMLInputElement>('input[aria-label="Maximum annealing length"]')!, "60");
    type(query<HTMLInputElement>('input[aria-label="Minimum annealing length"]')!, "37");
    design();
    expect(designPrimers).not.toHaveBeenCalled();
    expect(button("Design Primers").disabled).toBe(false);
    expect(primersShown()).toBe(true);
    expect(container.textContent).toMatch(/cannot design primers of 37 bases or more/);
  });

  it("drops the answer when the method changed in the meantime", async () => {
    setUp();
    design();
    click(query<HTMLInputElement>('input[type="radio"][name="clone-method"]:not(:checked)')!);
    // The panel is released at once and says why, rather than waiting for Primer3.
    expect(button("Design Primers").disabled).toBe(false);
    expect(status()).toMatch(/changed while the primers were being designed/);
    await finish();
    expect(primersShown()).toBe(false);
    expect(status()).toMatch(/changed while the primers were being designed/);
    expect(button("Design Primers").disabled).toBe(false);
  });

  it("drops the answer when the insert changed in the meantime", async () => {
    setUp();
    design();
    step("Insert");
    type(query<HTMLTextAreaElement>('[data-testid="clone-insert"]')!, otherInsert);
    step("Primers");
    await finish();
    expect(primersShown()).toBe(false);
    expect(button("Design Primers").disabled).toBe(false);
  });

  it("drops the answer when an enzyme changed in the meantime", async () => {
    setUp();
    design();
    step("Digest");
    choose("Upstream site", "EcoRI");
    step("Primers");
    await finish();
    expect(primersShown()).toBe(false);
  });

  it("drops a failure from Primer3 the same way", async () => {
    setUp();
    design();
    click(query<HTMLInputElement>('input[type="radio"][name="clone-method"]:not(:checked)')!);
    await act(async () => {
      pending.shift()!.reject(new Error("primer3_core crashed"));
    });
    expect(primersShown()).toBe(false);
    expect(container.textContent).not.toContain("primer3_core crashed");
  });

  it("uses the answer of the newer design when the old one is still outstanding", async () => {
    setUp();
    design();
    click(query<HTMLInputElement>('input[type="radio"][name="clone-method"]:not(:checked)')!);
    design();
    expect(designPrimers).toHaveBeenCalledTimes(2);
    expect(button(/Designing/).disabled).toBe(true);

    // The first answer comes late and is ignored: the panel is still waiting for the second.
    await finish();
    expect(primersShown()).toBe(false);
    expect(button(/Designing/).disabled).toBe(true);

    await finish();
    expect(primersShown()).toBe(true);
    expect(button("Design Primers").disabled).toBe(false);
  });

  it("ignores an answer that arrives after the panel was closed", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    setUp();
    design();
    act(() => root.render(null));
    await finish();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it.each(["Target Tm", "Minimum annealing length", "Maximum annealing length"])(
    "drops an outstanding response when %s is cleared", async (label) => {
      setUp();
      design();
      type(query<HTMLInputElement>(`input[aria-label="${label}"]`)!, "");
      await finish();
      expect(primersShown()).toBe(false);
      expect(status()).toMatch(/changed while the primers were being designed/);
    }
  );

  it("clears a completed result when the design option is toggled", async () => {
    setUp();
    design();
    await finish();
    expect(primersShown()).toBe(true);
    const label = [...container.querySelectorAll("label")].find((item) => item.textContent?.includes("Let Primer3"));
    click(label!.querySelector("input")!);
    expect(primersShown()).toBe(false);
    expect(status()).not.toMatch(/Designed a primer pair/);
  });

  it("leaves the primers alone when only an unrelated setting is touched", async () => {
    setUp();
    design();
    await finish();
    expect(primersShown()).toBe(true);
    // Settings that do not feed the design (here the name of the insert) keep the result.
    step("Insert");
    type(query<HTMLInputElement>('input[aria-label="Insert name"]')!, "my insert");
    step("Primers");
    expect(primersShown()).toBe(true);
  });
});
