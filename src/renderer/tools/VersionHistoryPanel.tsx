import { useEffect, useRef, useState } from "react";
import type { RevisionSummary } from "@ove/contracts";
import { describeError } from "../errors";
import { PanelHeader } from "./PrimerDesignPanel";

interface VersionHistoryPanelProps {
  close(): void;
  list(): Promise<RevisionSummary[]>;
  /** Resolves true once the version is loaded into the editor, false when it could not be. */
  restore(revision: RevisionSummary, signal: AbortSignal): Promise<boolean>;
}

export function revisionLength({ length, isProtein }: RevisionSummary): string {
  return `${length.toLocaleString()} ${isProtein ? "aa" : "bp"}`;
}

export function VersionHistoryPanel({ close, list, restore }: VersionHistoryPanelProps) {
  const [revisions, setRevisions] = useState<RevisionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    let active = true;
    void list()
      .then((items) => {
        if (active) setRevisions(items);
      })
      .catch((reason: unknown) => {
        if (active) setError(describeError(reason, "Unable to load version history."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [list]);

  const restoreRevision = async (revision: RevisionSummary): Promise<void> => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setRestoringId(revision.id);
    setRestoreError("");
    let restored = false;
    try {
      restored = await restore(revision, controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) setRestoreError(describeError(reason, "The version could not be restored."));
    }
    if (controller.signal.aborted) return;
    pending.current = null;
    setRestoringId(null);
    if (restored) close();
    else setRestoreError((current) => current || "The version could not be restored. It stays in the list; the sequence in the editor was not changed.");
  };

  return (
    <section className="toolPanel" aria-label="Version History">
      <PanelHeader title="Version History" close={close} />
      <div className="toolPanel__body toolPanel__body--narrow">
        <section className="toolCard">
          <h2>Saved Checkpoints</h2>
          <p className="toolCard__help">Up to 50 successful saves are kept locally for this file, within 256 MB; the newest is always kept. Restoring creates an unsaved edit and never overwrites the file.</p>
          {loading && <p>Loading history…</p>}
          {error && <p className="toolStatus toolStatus--error">{error}</p>}
          {restoreError && <p className="toolStatus toolStatus--error" role="alert" data-testid="restore-error">{restoreError}</p>}
          {!loading && !error && !revisions.length && <p className="historyEmpty">No saved checkpoints yet.</p>}
          <ol className="historyList">
            {revisions.map((revision) => (
              <li key={revision.id}>
                <div>
                  <strong>{revision.name || "Untitled Sequence"}</strong>
                  <span>{new Date(revision.savedAt).toLocaleString()}</span>
                </div>
                <span>{revisionLength(revision)}</span>
                <button
                  type="button"
                  disabled={restoringId !== null}
                  onClick={() => void restoreRevision(revision)}
                >
                  {restoringId === revision.id ? "Restoring…" : "Restore"}
                </button>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </section>
  );
}
