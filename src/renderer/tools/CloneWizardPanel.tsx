import { useEffect, useMemo, useRef, useState } from "react";
import type { PrimerDesignRequest, PrimerDesignResult, SequenceDocument } from "@ove/contracts";
import {
  annealingFromPrimer3,
  annealingRegion,
  buildClone,
  buildCloningPrimers,
  checkClonedOrf,
  cleanPastedSequence,
  cloningPrimer3Request,
  cutBackbone,
  cutsInInsert,
  describeBackboneBalance,
  describeInsertCuts,
  describeMcs,
  digestSequence,
  findMcsRegions,
  listEnzymes,
  mcsLabel,
  mcsRegionAt,
  PRIMER3_MAX_SIZE,
  primer3Unavailable,
  recommendDigests,
  reverseComplement,
  type CloneResult,
  type CloningMethod,
  type CloningPrimerSet,
  type CutSite,
  type DiagnosticDigest,
  type EnzymeDigest,
  type McsRegion,
  type OrfCheck
} from "../domain/cloning";
import { describeError } from "../errors";
import { PanelHeader } from "./PrimerDesignPanel";

export interface CloneWizardPanelProps {
  document: SequenceDocument;
  /** The editor's document now, checked before the result is handed over. */
  getDocument?(): SequenceDocument;
  close(): void;
  designPrimers(request: PrimerDesignRequest): Promise<PrimerDesignResult>;
  openClone(document: SequenceDocument, notices: string[]): Promise<void>;
}

const STEPS = ["Digest", "Insert", "Primers", "Clone"] as const;
type Step = (typeof STEPS)[number];

export interface SiteOption {
  key: string;
  label: string;
  site: CutSite;
}

/** One entry per usable cut, so an enzyme that cuts twice offers both of its sites. */
export function siteOptions(digest: EnzymeDigest[]): SiteOption[] {
  return digest.flatMap(({ enzyme, sites }) =>
    sites.flatMap((site, index) => site.unusable ? [] : [{
      key: `${enzyme.name}#${index}`,
      label: sites.length > 1
        ? `${enzyme.name} (${enzyme.site}) site ${index + 1} of ${sites.length}, at ${site.start + 1}`
        : `${enzyme.name} (${enzyme.site}) at ${site.start + 1}`,
      site
    }])
  );
}

export interface GroupedSites {
  /** Sites that fall inside a detected polylinker, offered first. */
  inMcs: SiteOption[];
  rest: SiteOption[];
  /** The heading for the first group. */
  label: string;
}

/** Puts the polylinker's sites at the top of a picker, where they are nearly always the ones wanted. */
export function groupSiteOptions(options: SiteOption[], regions: McsRegion[]): GroupedSites {
  const inMcs: SiteOption[] = [];
  const rest: SiteOption[] = [];
  for (const option of options) {
    if (mcsRegionAt(regions, option.site.start, option.site.end)) inMcs.push(option);
    else rest.push(option);
  }
  const label = regions.length > 1
    ? "In the annotated cloning sites"
    : regions[0] ? mcsLabel(regions[0]) : "";
  return { inMcs, rest, label };
}

export function describeDigest(digest: EnzymeDigest[]): string {
  const cutters = digest.length;
  const unique = digest.filter(({ sites }) => sites.length === 1 && !sites[0]!.unusable).length;
  return `${cutters} of the ${listEnzymes().length} enzymes cut this sequence; ${unique} of them cut it exactly once.`;
}

export function CloneWizardPanel({ document, getDocument, close, designPrimers, openClone }: CloneWizardPanelProps) {
  const vectorSequence = (document.sequence ?? "").toUpperCase();
  const circular = document.circular !== false;
  const isProtein = document.isProtein === true;
  const [step, setStep] = useState<Step>("Digest");

  const digest = useMemo(
    () => digestSequence(vectorSequence, circular, listEnzymes()),
    [vectorSequence, circular]
  );
  const options = useMemo(() => siteOptions(digest), [digest]);
  const mcsRegions = useMemo(() => findMcsRegions(document, digest), [document, digest]);
  const grouped = useMemo(() => groupSiteOptions(options, mcsRegions), [options, mcsRegions]);
  const [filter, setFilter] = useState("");
  const [uniqueOnly, setUniqueOnly] = useState(true);
  const [mcsOnly, setMcsOnly] = useState(false);
  const [upstreamKey, setUpstreamKey] = useState("");
  const [downstreamKey, setDownstreamKey] = useState("");

  const [pasted, setPasted] = useState("");
  const [insertName, setInsertName] = useState("");
  const [useReverseComplement, setUseReverseComplement] = useState(false);
  const cleaned = useMemo(() => cleanPastedSequence(pasted), [pasted]);
  const insert = useReverseComplement ? reverseComplement(cleaned.sequence) : cleaned.sequence;

  const [method, setMethod] = useState<CloningMethod>("ligation");
  const [protective, setProtective] = useState("TTTT");
  const [overlapLength, setOverlapLength] = useState(25);
  const [targetTm, setTargetTm] = useState(60);
  const [minLength, setMinLength] = useState(18);
  const [maxLength, setMaxLength] = useState(30);
  const [usePrimer3, setUsePrimer3] = useState(true);
  const [primers, setPrimers] = useState<CloningPrimerSet | null>(null);
  const [checkFrame, setCheckFrame] = useState(true);
  const [suggestDigests, setSuggestDigests] = useState(true);
  const [cloneName, setCloneName] = useState("");

  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [isError, setIsError] = useState(false);
  const say = (message: string, error = false): void => {
    setStatus(message);
    setIsError(error);
  };

  // Counts primer designs and every change of what they depend on. Primer3 runs in another
  // process, so the insert, the enzymes or the method can change while it is working; the
  // answer then belongs to a design that is no longer on screen and must not replace it.
  const primerRequest = useRef(0);
  const primersPending = useRef(false);

  // Primers belong to one insert cut with one pair of enzymes; keeping them after any of that
  // changes would show a pair that neither amplifies the insert nor fits the vector.
  useEffect(() => {
    primerRequest.current += 1;
    if (primersPending.current) {
      // The request in flight is abandoned, so the panel is released at once instead of
      // waiting for Primer3 to finish a result that will be thrown away.
      primersPending.current = false;
      setBusy(false);
      setStatus("The insert or the cloning settings changed while the primers were being designed, so that result was dropped. Design the primers again.");
      setIsError(false);
    } else if (primers) {
      setStatus("");
    }
    setPrimers(null);
  }, [
    insert, method, upstreamKey, downstreamKey, protective, overlapLength, vectorSequence,
    targetTm, minLength, maxLength, usePrimer3
  ]);
  // A result that arrives after the panel is closed has nowhere to go.
  useEffect(() => () => {
    primerRequest.current += 1;
  }, []);

  const upstream = options.find(({ key }) => key === upstreamKey)?.site;
  const downstream = downstreamKey
    ? options.find(({ key }) => key === downstreamKey)?.site
    : upstream;

  // The cloning enzymes may cut the insert as well, which decides whether the digest can be used.
  const insertCuts = useMemo(
    () => describeInsertCuts(
      cutsInInsert(insert, [upstream?.enzyme, downstream?.enzyme].filter((name): name is string => Boolean(name))),
      method
    ),
    [insert, upstream, downstream, method]
  );

  // Choosing a site of an enzyme that cuts elsewhere too would not give one clean backbone.
  const multipleCuts = useMemo(() => {
    const chosen = [...new Set([upstreamKey, downstreamKey].filter(Boolean).map((key) => key.split("#")[0]!))];
    return chosen.flatMap((name) => {
      const entry = digest.find(({ enzyme }) => enzyme.name === name);
      return entry && entry.sites.length > 1
        ? [`${name} cuts this vector ${entry.sites.length} times, so the digest would leave ${entry.sites.length} pieces rather than one backbone.`]
        : [];
    });
  }, [digest, upstreamKey, downstreamKey]);

  const limitProblem =
    !Number.isFinite(targetTm) || targetTm < 30 || targetTm > 85
      ? "The annealing temperature must be between 30 and 85 °C."
      : !Number.isFinite(minLength) || minLength < 10
        ? "The shortest annealing region is 10 bases."
        : !Number.isFinite(maxLength) || maxLength < minLength
          ? "The longest annealing region cannot be shorter than the shortest."
          : maxLength > 60
            ? "The longest annealing region is 60 bases."
            : method === "gibson" && (!Number.isFinite(overlapLength) || overlapLength < 10 || overlapLength > 80)
              ? "The vector homology must be between 10 and 80 bases."
              : null;

  const backbone = useMemo(
    () => upstream && downstream ? cutBackbone({ sequence: vectorSequence, upstream, downstream }) : null,
    [vectorSequence, upstream, downstream]
  );
  // Sites chosen in the opposite order of the vector keep the stretch between them, not the plasmid.
  const balanceWarning = backbone ? describeBackboneBalance(backbone) : null;

  const preview = useMemo((): { clone: CloneResult } | { error: string } | null => {
    if (!upstream || !downstream || !insert) return null;
    try {
      return {
        clone: buildClone({
          vector: { ...document, sequence: vectorSequence },
          insert,
          insertName: insertName.trim() || cleaned.name || "insert",
          upstream,
          downstream,
          method,
          ...(cloneName.trim() ? { cloneName: cloneName.trim() } : {}),
          ...(primers ? {
            primers: [
              { name: primers.forward.name, anneal: primers.forward.anneal, forward: true },
              { name: primers.reverse.name, anneal: primers.reverse.anneal, forward: false }
            ]
          } : {})
        })
      };
    } catch (error) {
      return { error: describeError(error, "The clone could not be built.") };
    }
  }, [document, vectorSequence, insert, insertName, cleaned.name, upstream, downstream, method, cloneName, primers]);

  const clone = preview && "clone" in preview ? preview.clone : null;
  const cloneSequence = clone?.document.sequence ?? "";
  const insertStart = clone?.insertStart ?? 0;
  const insertEnd = clone?.insertEnd ?? 0;
  const orientationUnknown = clone?.orientationUnknown ?? false;
  const oppositeClone = clone?.oppositeOrientation;

  // Screening enzymes are worth suggesting only for a clone that exists; the search digests the
  // clone, the vector and, when the direction is in doubt, the clone the other way round.
  const diagnostics = useMemo((): DiagnosticDigest[] => {
    if (!suggestDigests || !cloneSequence) return [];
    return recommendDigests({
      clone: cloneSequence,
      vector: vectorSequence,
      insertStart,
      insertEnd,
      orientationUnknown,
      ...(oppositeClone ? { oppositeClone } : {}),
      ...(method === "ligation" && upstream && downstream
        ? { releaseWith: [upstream.enzyme, downstream.enzyme] }
        : {})
    });
  }, [suggestDigests, cloneSequence, vectorSequence, insertStart, insertEnd, orientationUnknown, oppositeClone, method, upstream, downstream]);
  const frameCheck = useMemo((): OrfCheck | null => {
    if (!checkFrame || !clone) return null;
    return checkClonedOrf(clone.document.sequence ?? "", clone.insertStart, clone.insertEnd);
  }, [checkFrame, clone]);

  const designCloningPrimers = async (): Promise<void> => {
    if (!upstream || !downstream || !backbone || !insert) {
      say("Choose the cut sites and paste an insert first.", true);
      return;
    }
    if (limitProblem) {
      say(limitProblem, true);
      return;
    }
    const limits = { targetTm, minLength, maxLength };
    const requestId = ++primerRequest.current;
    const superseded = (): boolean => primerRequest.current !== requestId;
    primersPending.current = true;
    setBusy(true);
    try {
      let anneal: { forward: string; reverse: string; tm?: { forward?: number; reverse?: number } } = {
        forward: annealingRegion(insert, limits, true),
        reverse: annealingRegion(insert, limits, false)
      };
      const notes: string[] = [];
      const unavailable = usePrimer3 ? primer3Unavailable(insert, limits) : null;
      if (unavailable) notes.push(unavailable);
      if (usePrimer3 && !unavailable) {
        if (limits.maxLength > PRIMER3_MAX_SIZE) {
          notes.push(`Primer3 designs primers of up to ${PRIMER3_MAX_SIZE} bases, so it was asked for no more than that.`);
        }
        say("Running primer3_core…");
        try {
          const result = await designPrimers(cloningPrimer3Request(insert, limits));
          const picked = annealingFromPrimer3(result, insert);
          if (picked) {
            anneal = picked;
            const chosen = result.results[picked.index];
            const hairpin = [chosen?.forward?.hairpin, chosen?.reverse?.hairpin]
              .map(Number)
              .filter((value) => Number.isFinite(value) && value > 45);
            if (hairpin.length) {
              notes.push(`Primer3 reports a hairpin melting at ${Math.max(...hairpin).toFixed(1)} °C; a cloning primer cannot be moved, so order it and expect a weaker PCR.`);
            }
          } else {
            notes.push(
              result.error
                ? `Primer3: ${result.error}. The annealing regions were chosen by melting temperature instead.`
                : "Primer3 returned no pair that starts at both ends of the insert; the annealing regions were chosen by melting temperature instead."
            );
          }
        } catch (error) {
          notes.push(`${describeError(error, "Primer3 failed")}. The annealing regions were chosen by melting temperature instead.`);
        }
        // Whatever Primer3 said, it was about the insert and enzymes of the request, which may
        // have changed meanwhile. The change has already cleared the panel and said so.
        if (superseded()) return;
      }
      const designed = buildCloningPrimers({
        method,
        insert,
        vectorSequence,
        backbone,
        upstream,
        downstream,
        protective,
        overlapLength,
        forwardAnneal: anneal.forward,
        reverseAnneal: anneal.reverse,
        ...(anneal.tm ? { annealTm: anneal.tm } : {})
      });
      setPrimers({ ...designed, notes: [...notes, ...designed.notes] });
      say(`Designed a primer pair for a ${designed.ampliconLength} bp product.`);
    } finally {
      // A superseded request no longer owns the busy flag: the change that dropped it has
      // already cleared it, and a newer request may have set it again.
      if (!superseded()) {
        primersPending.current = false;
        setBusy(false);
      }
    }
  };

  const createClone = async (): Promise<void> => {
    if (!clone) {
      say(preview && "error" in preview ? preview.error : "Choose the cut sites and paste an insert first.", true);
      return;
    }
    // The editor stays usable while this panel is open. Everything here was worked out from
    // the sequence as it was when the panel opened, so a sequence that has changed since
    // would give a result built from bases the window no longer holds.
    const current = getDocument?.();
    if (current && ((current.sequence ?? "").toUpperCase() !== vectorSequence || (current.circular !== false) !== circular)) {
      say("The open sequence changed while this panel was open. Close the panel and open it again.", true);
      return;
    }
    setBusy(true);
    try {
      await openClone(clone.document, clone.warnings);
      say(`${clone.document.name} opened in a new window; it has not been saved yet.`);
    } catch (error) {
      say(describeError(error, "The clone could not be opened."), true);
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      say("Copied.");
    } catch (error) {
      say(describeError(error, "The primer could not be copied to the clipboard."), true);
    }
  };

  const rows = digest.filter(({ enzyme, sites }) => {
    if (uniqueOnly && sites.length !== 1) return false;
    if (mcsOnly && !sites.some((site) => mcsRegionAt(mcsRegions, site.start, site.end))) return false;
    const needle = filter.trim().toLowerCase();
    if (!needle) return true;
    // Isoschizomers are separate entries, so a search for BamHI should also find BnaI.
    return enzyme.name.toLowerCase().includes(needle)
      || enzyme.site.toLowerCase().includes(needle)
      || enzyme.aliases.some((alias) => alias.toLowerCase() === needle);
  });

  return (
    <section className="toolPanel cloneWizard" aria-label="Clone Wizard">
      <PanelHeader title="Clone Wizard" close={close} />
      <div className="toolPanel__body toolPanel__body--narrow">
        <nav className="cloneSteps" aria-label="Cloning steps">
          {STEPS.map((name, index) => (
            <button
              key={name}
              type="button"
              className={name === step ? "cloneSteps__step cloneSteps__step--current" : "cloneSteps__step"}
              aria-current={name === step ? "step" : undefined}
              onClick={() => setStep(name)}
            >
              <span className="cloneSteps__number" aria-hidden="true">{index + 1}</span>{name}
            </button>
          ))}
        </nav>

        {isProtein ? (
          <p className="toolStatus toolStatus--error">
            This is a protein sequence. The wizard clones DNA into a circular vector; open the coding sequence instead.
          </p>
        ) : !circular && (
          <p className="toolStatus toolStatus--error">
            This sequence is linear. The wizard clones into a circular vector; set the sequence to circular first.
          </p>
        )}

        {step === "Digest" && (
          <>
            <section className="toolCard">
              <h2>Cut Sites</h2>
              <p className="toolCard__help">{describeDigest(digest)} Enzymes shown with — for the end cut away from their recognition site (Type IIS) and cannot be chosen here; they need a Golden Gate workflow.</p>
              <div className="cloneMcs" data-testid="mcs-summary">
                {mcsRegions.length
                  ? mcsRegions.map((region) => <p key={`${region.start}-${region.end}`}>{describeMcs(region)}</p>)
                  : <p>No multiple cloning site is annotated, and the unique sites are spread out rather than clustered.</p>}
              </div>
              <div className="toolFields">
                <label className="toolField">
                  <span>Upstream site (5′ of the insert)</span>
                  <select aria-label="Upstream site" value={upstreamKey} onChange={(event) => setUpstreamKey(event.target.value)}>
                    <option value="">Choose an enzyme…</option>
                    {sitePicker(grouped, options)}
                  </select>
                </label>
                <label className="toolField">
                  <span>Downstream site (3′ of the insert)</span>
                  <select aria-label="Downstream site" value={downstreamKey} onChange={(event) => setDownstreamKey(event.target.value)}>
                    <option value="">Single digest — cut once with the enzyme above</option>
                    {sitePicker(grouped, options)}
                  </select>
                </label>
              </div>
              {backbone && (
                <p className="cloneSummary" data-testid="digest-summary">
                  {backbone.removed.length
                    ? `The digest takes out ${backbone.removed.length} bp and leaves a ${backbone.sequence.length} bp backbone.`
                    : `The digest opens the ${backbone.sequence.length} bp vector at one point.`}
                  {" "}
                  {upstream!.topSnip === downstream!.topSnip
                    ? `Both ends are ${endLabel(upstream!)}.`
                    : `Ends: ${endLabel(upstream!)} and ${endLabel(downstream!)}.`}
                </p>
              )}
              {balanceWarning && <p className="cloneWarning" data-testid="digest-balance">{balanceWarning}</p>}
              {multipleCuts.map((warning) => (
                <p key={warning} className="cloneWarning" data-testid="digest-warning">{warning}</p>
              ))}
            </section>

            <section className="toolCard">
              <h2>Restriction Analysis</h2>
              <div className="toolChoices toolChoices--row">
                <label><input type="checkbox" checked={uniqueOnly} onChange={(event) => setUniqueOnly(event.target.checked)} /> Only enzymes that cut once</label>
                {mcsRegions.length > 0 && (
                  <label><input type="checkbox" checked={mcsOnly} onChange={(event) => setMcsOnly(event.target.checked)} /> Only sites in that region</label>
                )}
                <input aria-label="Filter enzymes" placeholder="Filter by name, alias or site" value={filter} onChange={(event) => setFilter(event.target.value)} />
              </div>
              <div className="cloneTableScroll">
                <table className="cloneTable">
                  <thead><tr><th>Enzyme</th><th>Site</th><th>Cuts</th><th>Positions</th><th>End</th><th>Region</th></tr></thead>
                  <tbody>
                    {rows.map(({ enzyme, sites }) => {
                      const inside = sites
                        .map((site) => mcsRegionAt(mcsRegions, site.start, site.end))
                        .find((region) => region !== undefined);
                      return (
                        <tr key={enzyme.name} className={inside ? "cloneTable__row--mcs" : undefined}>
                          <td>{enzyme.name}</td>
                          <td><code>{enzyme.site}</code></td>
                          <td>{sites.length}</td>
                          <td>{sites.slice(0, 4).map((site) => site.start + 1).join(", ")}{sites.length > 4 ? ", …" : ""}</td>
                          <td>{sites[0]!.unusable ? "—" : endLabel(sites[0]!)}</td>
                          <td>{inside ? (inside.source === "annotation" ? inside.name ?? "MCS" : "cluster") : ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!rows.length && <p className="toolCard__help">No enzyme matches.</p>}
              </div>
            </section>
          </>
        )}

        {step === "Insert" && (
          <section className="toolCard cloneInsertCard">
            <h2>Insert</h2>
            <p className="toolCard__help">Paste a sequence in any form: plain bases, FASTA, a GenBank or EMBL file, or a numbered block copied from a web page. Everything that is not a base is removed.</p>
            <textarea
              aria-label="Insert sequence"
              data-testid="clone-insert"
              rows={10}
              spellCheck={false}
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
            />
            <div className="toolFields">
              <label className="toolField">
                <span>Insert name</span>
                <input
                  aria-label="Insert name"
                  value={insertName}
                  placeholder={cleaned.name ?? "insert"}
                  onChange={(event) => setInsertName(event.target.value)}
                />
              </label>
            </div>
            <div className="toolChoices">
              <label><input type="checkbox" checked={useReverseComplement} onChange={(event) => setUseReverseComplement(event.target.checked)} /> Put the insert in as its reverse complement</label>
            </div>
            {cleaned.sequence ? (
              <p className="cloneSummary" data-testid="insert-summary">
                Read {insert.length} bp from {formatName(cleaned.format)}{cleaned.name ? ` named ${cleaned.name}` : ""}.
                {cleaned.removed.length ? ` Dropped ${cleaned.removed.join(", ")}.` : ""}
              </p>
            ) : (
              pasted.trim() && <p className="toolStatus toolStatus--error">No bases were found in that text.</p>
            )}
            {cleaned.warnings.map((warning) => (
              <p className="cloneWarning" key={warning}>{warning}</p>
            ))}
            {insertCuts.map((warning) => (
              <p className="cloneWarning" data-testid="insert-cut" key={warning}>{warning}</p>
            ))}
          </section>
        )}

        {step === "Primers" && (
          <>
            <section className="toolCard">
              <h2>Method</h2>
              <div className="toolChoices">
                <label><input type="radio" name="clone-method" checked={method === "ligation"} onChange={() => setMethod("ligation")} /> Restriction digest and T4 ligation</label>
                <label><input type="radio" name="clone-method" checked={method === "gibson"} onChange={() => setMethod("gibson")} /> Gibson assembly</label>
              </div>
              <p className="toolCard__help">
                {method === "ligation"
                  ? "The primers carry the restriction site and a few bases outside it so the enzyme can hold on to the end of the product. The sites survive in the clone."
                  : "The primers carry the ends of the cut vector, so the insert joins without a scar. The restriction sites are not rebuilt."}
              </p>
              <div className="toolFields">
                {method === "ligation" ? (
                  <label className="toolField">
                    <span>Bases outside the site</span>
                    <input aria-label="Protective bases" value={protective} onChange={(event) => setProtective(event.target.value.toUpperCase())} />
                  </label>
                ) : (
                  <label className="toolField">
                    <span>Vector homology (bp)</span>
                    <input aria-label="Overlap length" type="number" min={15} max={80} value={overlapLength} onChange={(event) => setOverlapLength(Number(event.target.value))} />
                  </label>
                )}
                <label className="toolField">
                  <span>Annealing Tm (°C)</span>
                  <input aria-label="Target Tm" type="number" min={45} max={75} value={targetTm} onChange={(event) => setTargetTm(Number(event.target.value))} />
                </label>
                <label className="toolField">
                  <span>Annealing length min</span>
                  <input aria-label="Minimum annealing length" type="number" min={12} max={40} value={minLength} onChange={(event) => setMinLength(Number(event.target.value))} />
                </label>
                <label className="toolField">
                  <span>Annealing length max</span>
                  <input aria-label="Maximum annealing length" type="number" min={15} max={60} value={maxLength} onChange={(event) => setMaxLength(Number(event.target.value))} />
                </label>
              </div>
              <div className="toolChoices">
                <label><input type="checkbox" checked={usePrimer3} onChange={(event) => setUsePrimer3(event.target.checked)} /> Let Primer3 choose the annealing regions</label>
              </div>
              {limitProblem && <p className="toolStatus toolStatus--error">{limitProblem}</p>}
              <div className="toolPanel__actions">
                <button className="toolPanel__primary" type="button" disabled={busy || !insert || limitProblem !== null} onClick={() => void designCloningPrimers()}>
                  {busy ? "Designing…" : "Design Primers"}
                </button>
              </div>
            </section>

            {primers && (
              <section className="toolCard" data-testid="primer-results">
                <h2>Primers</h2>
                <table className="cloneTable clonePrimerTable">
                  <thead><tr><th /><th>Sequence (5′ → 3′)</th><th>Length</th><th>Anneal Tm</th><th>GC</th><th /></tr></thead>
                  <tbody>
                    {[primers.forward, primers.reverse].map((primer) => (
                      <tr key={primer.name}>
                        <th scope="row">{primer.forward ? "Forward" : "Reverse"}</th>
                        <td>
                          <code className="clonePrimer">
                            <span className="clonePrimer__tail">{primer.tail}</span>{primer.anneal}
                          </code>
                        </td>
                        <td>{primer.sequence.length} nt</td>
                        <td>{primer.annealTm.toFixed(1)} °C</td>
                        <td>{primer.gcPercent.toFixed(0)}%</td>
                        <td><button type="button" onClick={() => void copy(primer.sequence)}>Copy</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="toolCard__help">
                  The grey part is the tail that does not anneal. The product is {primers.ampliconLength} bp.
                  {primers.overlapTm === undefined ? "" : ` The ends shared with the vector melt at ${primers.overlapTm.toFixed(1)} °C.`}
                </p>
                {primers.notes.map((note) => <p className="cloneWarning" key={note}>{note}</p>)}
              </section>
            )}
          </>
        )}

        {step === "Clone" && (
          <section className="toolCard">
            <h2>New Construct</h2>
            <div className="toolFields">
              <label className="toolField">
                <span>Clone name</span>
                <input
                  aria-label="Clone name"
                  value={cloneName}
                  placeholder={clone?.document.name ?? "clone"}
                  onChange={(event) => setCloneName(event.target.value)}
                />
              </label>
            </div>
            <div className="toolChoices">
              <label><input type="checkbox" checked={checkFrame} onChange={(event) => setCheckFrame(event.target.checked)} /> Check the reading frame and translation of the clone</label>
              <label><input type="checkbox" checked={suggestDigests} onChange={(event) => setSuggestDigests(event.target.checked)} /> Suggest enzymes for checking the finished clone</label>
            </div>
            {preview && "error" in preview && <p className="toolStatus toolStatus--error">{preview.error}</p>}
            {clone && (
              <div data-testid="clone-preview">
                <p className="cloneSummary">
                  {clone.document.name} is {clone.document.sequence!.length} bp:
                  {" "}{clone.backbone.sequence.length} bp of backbone and {insert.length} bp of insert
                  {clone.document.sequence!.length - clone.backbone.sequence.length - insert.length > 0
                    ? `, plus ${clone.document.sequence!.length - clone.backbone.sequence.length - insert.length} bp of rebuilt restriction site`
                    : ""},
                  {" "}joined by {method === "gibson" ? "Gibson assembly" : "restriction ligation"}.
                </p>
                <dl className="cloneJunctions">
                  <dt>5′ junction</dt><dd><code>{clone.upstreamJunction}</code></dd>
                  <dt>3′ junction</dt><dd><code>{clone.downstreamJunction}</code></dd>
                </dl>
                {clone.warnings.map((warning) => <p className="cloneWarning" key={warning}>{warning}</p>)}
              </div>
            )}
            {frameCheck && (
              <div className="cloneFrameCheck" data-testid="frame-check">
                <h3>Reading frame</h3>
                <p className="cloneSummary">
                  The insert is {frameCheck.insertLength} bp
                  {frameCheck.multipleOfThree ? " (a whole number of codons)" : ` (${frameCheck.insertLength % 3} base(s) past a whole number of codons)`}
                  {frameCheck.startsWithAtg ? ", starts with ATG" : ""}
                  {frameCheck.endsWithStop ? " and ends with a stop codon" : ""}.
                </p>
                {frameCheck.notes.map((note) => <p className="cloneWarning" key={note}>{note}</p>)}
                {frameCheck.insertTranslation && (
                  <p className="cloneTranslation"><code>{frameCheck.insertTranslation}</code></p>
                )}
              </div>
            )}
            {suggestDigests && clone && (
              <div className="cloneDiagnostics" data-testid="diagnostic-digests">
                <h3>Verification digest</h3>
                {diagnostics.length ? (
                  <>
                    <table className="cloneTable">
                      <thead><tr><th>Digest</th><th>Clone</th><th>Parent vector</th><th>What it shows</th></tr></thead>
                      <tbody>
                        {diagnostics.map((digest) => (
                          <tr key={digest.enzymes.join("+")}>
                            <td>{digest.enzymes.join(" + ")}</td>
                            <td>{fragmentList(digest.fragments)}</td>
                            <td>{fragmentList(digest.vectorFragments)}</td>
                            <td>{digest.tells}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="toolCard__help">Fragment sizes in bp, largest first. Run the vector the clone was built from in the next lane.</p>
                  </>
                ) : (
                  <p className="toolCard__help">
                    No digest of this clone gives bands a gel would separate from the vector's own.
                    Screen the colonies by PCR across a junction, or sequence them.
                  </p>
                )}
              </div>
            )}
            <div className="toolPanel__actions">
              <button className="toolPanel__primary" type="button" disabled={busy || !clone} onClick={() => void createClone()}>
                {busy ? "Opening…" : "Create Clone"}
              </button>
            </div>
          </section>
        )}

        <div className="toolPanel__actions cloneNav">
          <button type="button" disabled={step === STEPS[0]} onClick={() => setStep(STEPS[STEPS.indexOf(step) - 1] ?? STEPS[0])}>Back</button>
          <button type="button" disabled={step === STEPS[STEPS.length - 1]} onClick={() => setStep(STEPS[STEPS.indexOf(step) + 1] ?? step)}>Next</button>
          <span className={isError ? "toolStatus toolStatus--error" : "toolStatus"} aria-live="polite">{status}</span>
        </div>
      </div>
    </section>
  );
}

function fragmentList(fragments: number[]): string {
  return fragments.length ? fragments.join(" + ") : "uncut";
}

/** The polylinker's sites first, under their own heading, then everything else. */
function sitePicker(grouped: GroupedSites, options: SiteOption[]) {
  if (!grouped.inMcs.length) return options.map(({ key, label }) => <option key={key} value={key}>{label}</option>);
  return (
    <>
      <optgroup label={grouped.label}>
        {grouped.inMcs.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
      </optgroup>
      {grouped.rest.length > 0 && (
        <optgroup label="Elsewhere on the vector">
          {grouped.rest.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </optgroup>
      )}
    </>
  );
}

function endLabel(site: CutSite): string {
  if (site.overhangType === "blunt") return `blunt (${site.enzyme})`;
  return `${site.overhangType} ${site.overhang} (${site.enzyme})`;
}

function formatName(format: string): string {
  return format === "genbank" ? "a GenBank file" : format === "fasta" ? "a FASTA record" : format === "embl" ? "an EMBL file" : "plain text";
}
