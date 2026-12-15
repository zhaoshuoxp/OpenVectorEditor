import { describe, expect, it } from "vitest";
import { withAlignmentPanel } from "@ove/editor-engine/panels";

describe("alignment result panels", () => {
  const panels = [
    [
      { id: "circular", name: "Circular Map", active: true },
      { id: "rail", name: "Linear Map" }
    ],
    [{ id: "sequence", name: "Sequence Map", active: true }]
  ];

  it("opens the alignment as the active, closable first tab of the first pane", () => {
    const result = withAlignmentPanel(panels, { id: "run-1", name: "pA Alignment" });
    expect(result[0]).toEqual([
      { id: "run-1", type: "alignment", name: "pA Alignment", active: true, canClose: true },
      { id: "circular", name: "Circular Map", active: false },
      { id: "rail", name: "Linear Map", active: false }
    ]);
    expect(result[1]).toBe(panels[1]);
  });

  it("re-activates an existing alignment tab instead of duplicating it", () => {
    const once = withAlignmentPanel(panels, { id: "run-1", name: "pA Alignment" });
    const twice = withAlignmentPanel(once, { id: "run-1", name: "pA Alignment" });
    expect(twice[0]!.filter(({ id }) => id === "run-1")).toHaveLength(1);
    expect(twice[0]![0]).toMatchObject({ id: "run-1", active: true });
  });

  it("creates a pane when the editor has none yet", () => {
    expect(withAlignmentPanel(undefined, { id: "run-2", name: "Run" })).toEqual([
      [{ id: "run-2", type: "alignment", name: "Run", active: true, canClose: true }]
    ]);
  });
});
