import type { AlignmentResult } from "@ove/contracts";

export const ALIGNMENT_TYPE_LABELS: Record<AlignmentResult["mode"], string> = {
  multiple: "Multiple Sequence Alignment",
  pairwise: "Pairwise Alignment",
  reference: "Alignment to Reference"
};

export interface PanelDefinition {
  id: string;
  type?: string;
  name?: string;
  active?: boolean;
  canClose?: boolean;
  [key: string]: unknown;
}

/**
 * OVE's own alignment dialog dispatches createNewAlignment (adds a closable tab) and then
 * upsertAlignmentRun (stores the data). The public editor API only exposes the second step,
 * so the tab is added here: prepended to the first group and made active, like OVE does.
 */
export function withAlignmentPanel(
  panelsShown: PanelDefinition[][] | undefined,
  alignment: Pick<AlignmentResult, "id" | "name">
): PanelDefinition[][] {
  const groups = panelsShown?.length ? panelsShown : [[]];
  const panel: PanelDefinition = {
    id: alignment.id,
    type: "alignment",
    name: alignment.name,
    active: true,
    canClose: true
  };
  return groups.map((group, index) => {
    if (index !== 0) return group;
    const others = group
      .filter((item) => item.id !== alignment.id)
      .map((item) => ({ ...item, active: false }));
    return [panel, ...others];
  });
}
