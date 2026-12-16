import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { AlignmentRequest, AlignmentResult, SequenceDocument } from "@ove/contracts";
import { AlignmentPanel } from "../../src/renderer/tools/AlignmentPanel";
import { AutoAnnotatePanel } from "../../src/renderer/tools/AutoAnnotatePanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const vector: SequenceDocument = { name: "pTest", circular: true, sequence: "ACGT".repeat(40) };
const edited: SequenceDocument = { ...vector, sequence: `${vector.sequence!}TTTTTTTT` };

const alignment: AlignmentResult = {
  id: "run-1",
  name: "pTest Alignment",
  type: "multiple",
  sequences: [],
  alignedSequences: []
} as unknown as AlignmentResult;

describe("a tool panel the user walks away from", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const button = (label: string | RegExp): HTMLButtonElement => {
    const found = [...container.querySelectorAll("button")].find(({ textContent }) =>
      typeof label === "string" ? textContent?.trim() === label : label.test(textContent ?? "")
    );
    if (!found) throw new Error(`No button ${String(label)}`);
    return found;
  };
  const click = (element: HTMLElement): void => void act(() => element.click());

  describe("Alignment", () => {
    let resolveAlignment: (result: AlignmentResult) => void;
    let align: Mock<(request: AlignmentRequest) => Promise<AlignmentResult>>;
    let cancel: Mock<() => Promise<void>>;
    let apply: Mock<(result: AlignmentResult) => void>;
    let close: Mock<() => void>;
    let currentDocument: SequenceDocument;

    const render = (): void => {
      act(() => root.render(createElement(AlignmentPanel, {
        document: vector,
        getDocument: () => currentDocument,
        chooseFiles: async () => [
          { filePath: "/tmp/read.fasta", document: { name: "read", sequence: "ACGTACGTAC" } }
        ],
        listMethods: async () => [],
        align,
        cancel,
        apply,
        close
      })));
    };

    beforeEach(() => {
      currentDocument = vector;
      align = vi.fn(() => new Promise<AlignmentResult>((resolve) => {
        resolveAlignment = resolve;
      })) as typeof align;
      cancel = vi.fn(async () => undefined) as typeof cancel;
      apply = vi.fn();
      close = vi.fn();
    });

    const start = async (): Promise<void> => {
      render();
      await act(async () => void button("Add Files…").click());
      click(button("Create Alignment"));
      expect(align).toHaveBeenCalledTimes(1);
    };

    it("aligns against the vector as it is now, not as it was when the panel opened", async () => {
      await start();
      expect(align.mock.calls[0]![0].sequences[0]!.sequence).toBe(vector.sequence);

      act(() => root.unmount());
      root = createRoot(container);
      align.mockClear();
      currentDocument = edited;
      await start();
      expect(align.mock.calls[0]![0].sequences[0]!.sequence).toBe(edited.sequence);
    });

    it("cancels the run when the panel is closed while it is still going", async () => {
      await start();
      act(() => root.unmount());
      expect(cancel).toHaveBeenCalledTimes(1);
      root = createRoot(container);
    });

    it("drops a result that arrives after the panel was closed", async () => {
      await start();
      act(() => root.unmount());
      await act(async () => {
        resolveAlignment(alignment);
      });
      // Adding the tab and calling close() now would shut whatever tool the user opened next.
      expect(apply).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      root = createRoot(container);
    });

    it("adds the alignment when the panel is still open", async () => {
      await start();
      await act(async () => {
        resolveAlignment(alignment);
      });
      expect(apply).toHaveBeenCalledWith(alignment);
      expect(close).toHaveBeenCalledTimes(1);
    });
  });

  describe("Auto Annotate", () => {
    const m13 = "TGTAAAACGACGGCCAGT";
    const sequence = `${"ACGT".repeat(10)}${m13}${"ACGT".repeat(10)}`;
    const csv = `name,description,sequence,type,isRegex,matchType\nM13-fwd,,${m13},primer_bind,false,dna`;
    let apply: Mock<(document: SequenceDocument) => void>;
    let close: Mock<() => void>;
    let currentDocument: SequenceDocument;

    const status = (): string => container.querySelector(".toolStatus")?.textContent ?? "";

    beforeEach(() => {
      apply = vi.fn();
      close = vi.fn();
      currentDocument = { name: "pTest", circular: true, sequence };
      act(() => root.render(createElement(AutoAnnotatePanel, {
        kind: "features",
        getDocument: () => currentDocument,
        apply,
        close
      })));
      const textarea = container.querySelector("textarea")!;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      act(() => {
        setter.call(textarea, csv);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      click(button("Find Matches"));
      expect(status()).toContain("Found 1");
    });

    it("adds the matches to the document the editor holds now", () => {
      // An annotation added elsewhere while the panel was open must survive the Add.
      currentDocument = { ...currentDocument, features: [{ id: "existing", name: "ori", start: 0, end: 3 }] };
      click(button(/^Add 1 Features$/));
      const [added] = apply.mock.calls[0]!;
      expect(added.features).toHaveLength(2);
      expect(added.features![0]).toMatchObject({ name: "ori" });
      expect(added.features![1]).toMatchObject({ name: "M13-fwd" });
      expect(close).toHaveBeenCalledTimes(1);
    });

    it("refuses to add matches whose coordinates no longer fit the sequence", () => {
      // The user pressed Undo (or edited) behind the panel: writing the old copy back with the
      // annotations would undo their edit and leave the matches pointing at the wrong bases.
      currentDocument = { ...currentDocument, sequence: `AAAA${sequence}` };
      click(button(/^Add 1 Features$/));
      expect(apply).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(status()).toContain("changed after the search");
    });
  });
});
