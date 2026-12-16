// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { SequenceDocument } from "@ove/contracts";
import { TeselagenOveAdapter, type EditorSession } from "@ove/editor-engine";

/**
 * OVE itself needs a browser, so these tests give the session a stand-in with the one OVE
 * behaviour the unsaved-changes tracking rests on. Its sequence-data reducer
 * (redux/sequenceData/index.js) gives every changed state a new id when the incoming data
 * carries one and the fixed "initialLoadId" when it does not, and undo and redo bring back
 * earlier snapshots together with the ids they had.
 */
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown> & { stateTrackingId?: string };
  interface Snapshot { sequenceData: Data }
  interface History { past?: Snapshot[]; future?: Snapshot[] }

  let counter = 0;
  const nextId = (): string => `state-${++counter}`;

  class FakeEditor {
    public readonly state: {
      sequenceData: Data;
      sequenceDataHistory: History;
      annotationVisibility: Record<string, unknown>;
    } = { sequenceData: {}, sequenceDataHistory: {}, annotationVisibility: {} };

    public getState() {
      return this.state;
    }

    public close(): void {}

    /** What OVE's reducer does with sequence data it is handed. */
    private reduce(incoming: Data): Data {
      if (JSON.stringify(incoming) === JSON.stringify(this.state.sequenceData)) return this.state.sequenceData;
      return { ...incoming, stateTrackingId: incoming.stateTrackingId ? nextId() : "initialLoadId" };
    }

    public updateEditor(update: {
      sequenceData?: Data;
      justPassingPartialSeqData?: boolean;
      sequenceDataHistory?: History;
      annotationVisibility?: Record<string, unknown>;
    }): void {
      if (update.sequenceDataHistory) this.state.sequenceDataHistory = update.sequenceDataHistory;
      // OVE deep-merges visibility into the object it already holds (lodash merge in
      // redux/index.js customDeepMerge) and hides cut sites when a large sequence is loaded.
      if (update.annotationVisibility) Object.assign(this.state.annotationVisibility, update.annotationVisibility);
      if (update.sequenceData && String(update.sequenceData.sequence ?? "").length > 20) {
        Object.assign(this.state.annotationVisibility, { cutsites: false });
      }
      if (update.sequenceData) {
        const incoming = update.justPassingPartialSeqData
          ? { ...this.state.sequenceData, ...update.sequenceData }
          : update.sequenceData;
        this.state.sequenceData = this.reduce(incoming);
      }
    }

    /** An edit made by the user: it lands on the undo stack, unlike updateEditor. */
    public edit(patch: Data): void {
      const history = this.state.sequenceDataHistory;
      this.state.sequenceDataHistory = {
        past: [...(history.past ?? []), { sequenceData: this.state.sequenceData }],
        future: []
      };
      this.state.sequenceData = this.reduce({ ...this.state.sequenceData, ...patch });
    }

    public undo(): void {
      const { past = [], future = [] } = this.state.sequenceDataHistory;
      const previous = past[past.length - 1];
      if (!previous) throw new Error("Nothing to undo.");
      this.state.sequenceDataHistory = {
        past: past.slice(0, -1),
        future: [{ sequenceData: this.state.sequenceData }, ...future]
      };
      this.state.sequenceData = previous.sequenceData;
    }

    public redo(): void {
      const { past = [], future = [] } = this.state.sequenceDataHistory;
      const next = future[0];
      if (!next) throw new Error("Nothing to redo.");
      this.state.sequenceDataHistory = {
        past: [...past, { sequenceData: this.state.sequenceData }],
        future: future.slice(1)
      };
      this.state.sequenceData = next.sequenceData;
    }
  }

  const editors: FakeEditor[] = [];
  return { FakeEditor, editors };
});

vi.mock("@teselagen/ove", () => ({
  createVectorEditor: () => {
    const editor = new fake.FakeEditor();
    fake.editors.push(editor);
    return editor;
  }
}));

function mount(document: SequenceDocument): { session: EditorSession; editor: InstanceType<typeof fake.FakeEditor> } {
  const session = new TeselagenOveAdapter().mount({} as HTMLElement, {
    document,
    axisFontScalePercent: 100,
    onAxisFontScaleChange: () => undefined,
    onOpenTool: () => undefined,
    onRename: () => undefined,
    onSave: async () => undefined
  });
  return { session, editor: fake.editors[fake.editors.length - 1]! };
}

const original: SequenceDocument = { name: "plasmid", sequence: "ACGTACGTAC", circular: true };
const replacement: SequenceDocument = { name: "plasmid", sequence: "TTTTACGTAC", circular: true };

describe("unsaved changes of the editor session", () => {
  it("starts out saved", () => {
    const { session } = mount(original);
    expect(session.isDirty()).toBe(false);
  });

  it("counts an edit as unsaved until the document is marked saved", () => {
    const { session, editor } = mount(original);
    editor.edit({ sequence: "ACGTACGTACG" });
    expect(session.isDirty()).toBe(true);
    session.markSaved();
    expect(session.isDirty()).toBe(false);
  });

  it("is clean again once undo returns to the saved state", () => {
    const { session, editor } = mount(original);
    editor.edit({ sequence: "ACGTACGTACG" });
    editor.undo();
    expect(session.isDirty()).toBe(false);
  });

  it("counts an undo after saving as unsaved, because the file holds the edit", () => {
    const { session, editor } = mount(original);
    editor.edit({ sequence: "ACGTACGTACG" });
    session.markSaved();
    editor.undo();
    expect(session.isDirty()).toBe(true);
    // Redoing brings back exactly what was saved.
    editor.redo();
    expect(session.isDirty()).toBe(false);
  });

  it("keeps counting undo steps past several saves", () => {
    const { session, editor } = mount(original);
    editor.edit({ sequence: "AAAA" });
    session.markSaved();
    editor.edit({ sequence: "AAAAC" });
    session.markSaved();
    editor.undo();
    expect(session.isDirty()).toBe(true);
    editor.undo();
    expect(session.isDirty()).toBe(true);
    editor.redo();
    editor.redo();
    expect(session.isDirty()).toBe(false);
  });

  it("does not take an undo back to the loaded document for the saved one", () => {
    // A document handed to OVE without a state id comes back as "initialLoadId", and so did the
    // document it replaced: after Save, Undo then looked like the saved state and the window
    // could be closed without asking. Every document now carries an id of its own.
    const { session, editor } = mount(original);
    session.updateDocument(replacement);
    session.markSaved();
    expect(session.isDirty()).toBe(false);
    expect(editor.state.sequenceData.stateTrackingId).not.toBe("initialLoadId");
    editor.undo();
    expect(editor.state.sequenceData.sequence).toBe(original.sequence);
    expect(session.isDirty()).toBe(true);
  });

  it("counts a document pushed in from outside as unsaved, and undo steps back to the one before", () => {
    const { session, editor } = mount(original);
    session.updateDocument(replacement);
    expect(session.isDirty()).toBe(true);
    expect(session.getDocument().sequence).toBe(replacement.sequence);
    editor.undo();
    expect(session.getDocument().sequence).toBe(original.sequence);
  });

  it("counts loading identical content from outside as unsaved too", () => {
    // Restoring a version that equals what is open still replaces the document, and the
    // window has not saved that replacement.
    const { session } = mount(original);
    session.updateDocument({ ...original });
    expect(session.isDirty()).toBe(true);
    session.markSaved();
    expect(session.isDirty()).toBe(false);
  });

  it("changes the content token with every edit and keeps it while nothing changes", () => {
    const { session, editor } = mount(original);
    const initial = session.contentToken();
    expect(session.contentToken()).toBe(initial);
    editor.edit({ sequence: "ACGTACGTACG" });
    const edited = session.contentToken();
    expect(edited).not.toBe(initial);
    session.markSaved();
    // Saving is not an edit: a save that finishes late must still tell the two apart.
    expect(session.contentToken()).toBe(edited);
    session.updateDocument(replacement);
    expect(session.contentToken()).not.toBe(edited);
  });
});

describe("renaming after a save", () => {
  it("adopts the saved name without an undo step and without leaving unsaved changes", () => {
    const { session, editor } = mount(original);
    const undoStepsBefore = editor.state.sequenceDataHistory.past?.length ?? 0;
    session.setName("saved as");
    session.markSaved();
    expect(session.getDocument().name).toBe("saved as");
    expect(session.getDocument().sequence).toBe(original.sequence);
    expect(editor.state.sequenceDataHistory.past?.length ?? 0).toBe(undoStepsBefore);
    expect(session.isDirty()).toBe(false);
  });

  it("does nothing when the name is already the one on screen", () => {
    const { session } = mount(original);
    const before = session.contentToken();
    session.setName("plasmid");
    expect(session.contentToken()).toBe(before);
    expect(session.isDirty()).toBe(false);
  });

  it("keeps an edit made while the file was being written unsaved", () => {
    const { session, editor } = mount(original);
    const tokenAtRequest = session.contentToken();
    editor.edit({ sequence: "ACGTACGTACG" });
    // The caller compares tokens and skips setName and markSaved when they differ.
    expect(session.contentToken()).not.toBe(tokenAtRequest);
    expect(session.isDirty()).toBe(true);
  });
});

describe("replacing the document", () => {
  it("keeps the annotations the user chose to show", () => {
    const { session, editor } = mount(original);
    editor.updateEditor({ annotationVisibility: { cutsites: true } });
    session.updateDocument({ name: "plasmid", sequence: "ACGT".repeat(10), circular: true });
    expect(editor.state.annotationVisibility.cutsites).toBe(true);
  });
});
