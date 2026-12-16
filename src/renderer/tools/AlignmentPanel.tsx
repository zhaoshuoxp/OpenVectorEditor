import { useEffect, useRef, useState } from "react";
import type {
  AlignmentFile,
  AlignmentMethod,
  AlignmentMethodInfo,
  AlignmentRequest,
  AlignmentResult,
  AlignmentSequence,
  MafftStrategy,
  SequenceDocument
} from "@ove/contracts";
import { documentToAlignmentSequence } from "../domain/sequence";
import { describeError } from "../errors";
import { PanelHeader } from "./PrimerDesignPanel";

interface AlignmentPanelProps {
  document: SequenceDocument;
  /** The editor's document now; the reference is taken from it when the alignment starts. */
  getDocument?(): SequenceDocument;
  close(): void;
  chooseFiles(): Promise<AlignmentFile[]>;
  listMethods(): Promise<AlignmentMethodInfo[]>;
  align(request: AlignmentRequest): Promise<AlignmentResult>;
  cancel(): Promise<void>;
  apply(result: AlignmentResult): void;
}

const BUILT_IN_METHOD: AlignmentMethodInfo = {
  method: "biomsa",
  label: "BioMSA (built-in)",
  version: "0.2.4",
  available: true
};

const METHOD_HELP: Record<AlignmentMethod, string> = {
  biomsa: "Progressive alignment in JavaScript. Always available; fine for a handful of similar sequences.",
  mafft: "Fast and accurate for most nucleotide alignments. L-INS-i is the most accurate for fewer than ~200 sequences.",
  muscle: "MUSCLE 5 progressive alignment with refinement; accurate for small to medium sets.",
  clustalo: "Clustal Omega guided by HMM profiles; designed mainly for proteins, slower on long DNA."
};

const MAFFT_STRATEGY_LABELS: Record<MafftStrategy, string> = {
  auto: "Auto (choose by data size)",
  fftns2: "FFT-NS-2 (fast)",
  fftnsi: "FFT-NS-i (iterative refinement)",
  linsi: "L-INS-i (accurate, local pairs)",
  ginsi: "G-INS-i (global, similar lengths)",
  einsi: "E-INS-i (long unalignable gaps)"
};

function listedSequence(document: SequenceDocument, fallback: string): AlignmentSequence & { unit: string } {
  return { ...documentToAlignmentSequence(document, fallback), unit: document.isProtein === true ? "aa" : "bp" };
}

export function AlignmentPanel({ document, getDocument, close, chooseFiles, listMethods, align, cancel, apply }: AlignmentPanelProps) {
  const [sequences, setSequences] = useState(() => [
    listedSequence(document, "Current Sequence")
  ]);
  const [mode, setMode] = useState<AlignmentRequest["mode"]>("multiple");
  const [autoTrim, setAutoTrim] = useState(true);
  const [autoOrient, setAutoOrient] = useState(true);
  const [methods, setMethods] = useState<AlignmentMethodInfo[]>([BUILT_IN_METHOD]);
  const [method, setMethod] = useState<AlignmentMethod>("biomsa");
  const [mafftStrategy, setMafftStrategy] = useState<MafftStrategy>("auto");
  const [clustaloIterations, setClustaloIterations] = useState(0);

  useEffect(() => {
    let active = true;
    void listMethods()
      .then((available) => {
        if (active && available.length) setMethods(available);
      })
      .catch(() => {
        // Keep the built-in aligner when the bundled programs cannot be listed.
      });
    return () => {
      active = false;
    };
  }, [listMethods]);
  const [busy, setBusy] = useState(false);
  // Closing the panel abandons a running alignment: it is cancelled, and a result that still
  // arrives is dropped instead of adding a tab and closing whatever panel is open by then.
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (busyRef.current) void cancelRef.current().catch(() => undefined);
    };
  }, []);
  const [status, setStatus] = useState("Add one or more sequences to create an offline alignment.");
  const [isError, setIsError] = useState(false);

  const addFiles = async (): Promise<void> => {
    try {
      const files = await chooseFiles();
      const added = files
        .map(({ filePath, document: addedDocument }, index) =>
          listedSequence(addedDocument, `${filePath.split(/[\\/]/).pop() ?? "Sequence"} ${index + 1}`)
        )
        .filter(({ sequence }) => sequence.length > 0);
      // Two files exported from the same record carry the same id, as does the vector's own
      // file added as a read. The alignment view keys its tracks by id, so each one is given
      // one of its own.
      setSequences((current) => {
        const taken = new Set(current.map(({ id }) => id));
        return [...current, ...added.map((sequence) => {
          const id = taken.has(sequence.id) ? crypto.randomUUID() : sequence.id;
          taken.add(id);
          return { ...sequence, id };
        })];
      });
      const warnings = files.flatMap((file) => file.warnings ?? []);
      if (added.length) {
        setStatus([`Added ${added.length} sequence(s).`, ...warnings].join(" "));
        setIsError(warnings.length > 0);
      } else if (files.length) {
        setStatus("The selected files do not contain any sequence.");
        setIsError(true);
      }
    } catch (error) {
      setStatus(describeError(error, "Unable to add sequence files."));
      setIsError(true);
    }
  };

  const run = async (): Promise<void> => {
    if (sequences.length < 2) {
      setStatus("At least two sequences are required.");
      setIsError(true);
      return;
    }
    // Edits made while the panel was open count: the reference is the vector as it is now.
    const toAlign = sequences.map(({ unit: _unit, ...sequence }) => sequence);
    if (getDocument) {
      toAlign[0] = { ...documentToAlignmentSequence(getDocument(), "Current Sequence"), name: sequences[0]!.name };
    }
    if (!toAlign[0]!.sequence) {
      setStatus("The current document has no sequence to align the others to.");
      setIsError(true);
      return;
    }
    setBusy(true);
    busyRef.current = true;
    const methodInfo = methods.find((item) => item.method === method) ?? BUILT_IN_METHOD;
    setStatus(`Running ${methodInfo.label} locally…`);
    setIsError(false);
    try {
      const result = await align({
        // A cleared name box falls back to a number instead of failing the request.
        sequences: toAlign.map((sequence, index) => ({
          ...sequence,
          name: sequence.name.trim() || `Sequence ${index + 1}`
        })),
        mode,
        autoTrim,
        autoOrient,
        method,
        options: method === "mafft"
          ? { mafftStrategy }
          : method === "clustalo"
            ? { clustaloIterations }
            : {}
      });
      if (!mountedRef.current) return;
      apply(result);
      setStatus(`Alignment complete: ${toAlign.length} sequences.`);
      close();
    } catch (error) {
      if (!mountedRef.current) return;
      setStatus(describeError(error, "Alignment failed."));
      setIsError(true);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <section className="toolPanel" aria-label="Alignment">
      <PanelHeader title="Alignment" close={close} />
      <div className="toolPanel__body toolPanel__body--narrow">
        <section className="toolCard">
          <h2>Sequences</h2>
          <p className="toolCard__help">The current vector is the reference sequence. ABI/AB1, GenBank, FASTA and TeselaGen JSON files are supported.</p>
          <ol className="alignmentList">
            {sequences.map((sequence, index) => (
              <li key={`${sequence.id}-${index}`}>
                <span className="alignmentList__index">{index === 0 ? "Reference" : index + 1}</span>
                <input
                  aria-label={`Sequence ${index + 1} name`}
                  value={sequence.name}
                  onChange={(event) => setSequences((current) => current.map((item, itemIndex) =>
                    itemIndex === index ? { ...item, name: event.target.value } : item
                  ))}
                />
                <span>{sequence.sequence.length.toLocaleString()} {sequence.unit}</span>
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => setSequences((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                >Remove</button>
              </li>
            ))}
          </ol>
          <button type="button" onClick={() => void addFiles()}>Add Files…</button>
        </section>

        <section className="toolCard">
          <h2>Algorithm</h2>
          <div className="toolFields">
            <label className="toolField">
              <span>Method</span>
              <select
                aria-label="Alignment algorithm"
                value={method}
                onChange={(event) => setMethod(event.target.value as AlignmentMethod)}
              >
                {methods.map((item) => (
                  <option key={item.method} value={item.method} disabled={!item.available}>
                    {item.method === "biomsa" ? item.label : `${item.label} ${item.version}`}
                    {item.available ? "" : " (not included in this build)"}
                  </option>
                ))}
              </select>
            </label>
            {method === "mafft" && (
              <label className="toolField">
                <span>Strategy</span>
                <select
                  aria-label="MAFFT strategy"
                  value={mafftStrategy}
                  onChange={(event) => setMafftStrategy(event.target.value as MafftStrategy)}
                >
                  {(Object.keys(MAFFT_STRATEGY_LABELS) as MafftStrategy[]).map((strategy) => (
                    <option key={strategy} value={strategy}>{MAFFT_STRATEGY_LABELS[strategy]}</option>
                  ))}
                </select>
              </label>
            )}
            {method === "clustalo" && (
              <label className="toolField">
                <span>Iterations</span>
                <select
                  aria-label="Clustal Omega iterations"
                  value={clustaloIterations}
                  onChange={(event) => setClustaloIterations(Number(event.target.value))}
                >
                  {[0, 1, 2, 3, 4, 5].map((count) => (
                    <option key={count} value={count}>{count === 0 ? "None (default)" : count}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <p className="toolCard__help">{METHOD_HELP[method]}</p>
        </section>

        <section className="toolCard">
          <h2>Alignment Type</h2>
          <div className="toolChoices">
            <label><input type="radio" checked={mode === "multiple"} onChange={() => setMode("multiple")} /> Multiple sequence alignment</label>
            <label><input type="radio" checked={mode === "pairwise"} onChange={() => setMode("pairwise")} /> Pairwise to current vector</label>
            <label><input type="radio" checked={mode === "reference"} onChange={() => setMode("reference")} /> Align to reference</label>
            <label><input type="checkbox" checked={autoTrim} onChange={(event) => setAutoTrim(event.target.checked)} /> Quality trim chromatograms</label>
            <label><input type="checkbox" checked={autoOrient} onChange={(event) => setAutoOrient(event.target.checked)} /> Reverse-complement reads from the opposite strand</label>
          </div>
        </section>

        <div className="toolPanel__actions">
          <button className="toolPanel__primary" type="button" disabled={busy} onClick={() => void run()}>{busy ? "Aligning…" : "Create Alignment"}</button>
          {busy && <button type="button" onClick={() => void cancel()}>Cancel</button>}
          <span className={isError ? "toolStatus toolStatus--error" : "toolStatus"} aria-live="polite">{status}</span>
        </div>
      </div>
    </section>
  );
}
