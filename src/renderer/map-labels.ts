const STRETCHED_LABEL = "text.veCircularViewLabelText[textLength]";

/**
 * OVE pins every outer label of the circular map to a fixed `textLength` measured for a
 * monospaced font and fills it with `lengthAdjust="spacing"`. With the proportional map font
 * that letter-spaces short names ("t e t"), so the attributes are removed as labels render.
 * Label placement is unaffected: OVE lays labels out from its own measurements, and the
 * natural sans-serif text is never wider than the space it reserved.
 */
export function releaseCircularLabelWidths(root: Element): () => void {
  const release = (element: Element): void => {
    element.removeAttribute("textLength");
    element.removeAttribute("lengthAdjust");
  };
  const releaseWithin = (node: Node): void => {
    if (!(node instanceof Element)) return;
    if (node.matches(STRETCHED_LABEL)) release(node);
    node.querySelectorAll(STRETCHED_LABEL).forEach(release);
  };

  releaseWithin(root);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") releaseWithin(record.target);
      else record.addedNodes.forEach(releaseWithin);
    }
  });
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["textLength"] });
  return () => observer.disconnect();
}
