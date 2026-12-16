import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { sequenceDocumentSchema, type DocumentRevision, type RevisionSummary, type SequenceDocument } from "@ove/contracts";

const maximumRevisions = 50;
/** Older checkpoints are dropped once a file's history passes this size (the newest is always kept). */
const maximumHistoryBytes = 256 * 1024 * 1024;

interface IndexEntry extends RevisionSummary {
  bytes: number;
}

/**
 * Save checkpoints, kept per file. Each revision is a file of its own next to a small index,
 * so a save writes one document instead of re-reading and rewriting the whole history, and
 * the history list sends names and sizes rather than every stored sequence.
 */
export class HistoryService {
  /**
   * Everything that touches one file's history runs one step at a time: two records would
   * overwrite each other's index, and a list could otherwise start the conversion of an old
   * history while a record is writing the new one.
   */
  private readonly queues = new Map<string, Promise<unknown>>();

  public constructor(private readonly rootDirectory: string) {}

  public list(filePath: string): Promise<RevisionSummary[]> {
    return this.enqueue(filePath, async () =>
      (await this.readIndex(filePath)).map(({ bytes: _bytes, ...summary }) => summary)
    );
  }

  public get(filePath: string, revisionId: string): Promise<DocumentRevision | null> {
    return this.enqueue(filePath, async () => {
      const entry = (await this.readIndex(filePath)).find(({ id }) => id === revisionId);
      if (!entry) return null;
      try {
        const document: unknown = JSON.parse(await fs.readFile(this.revisionPath(filePath, entry.id), "utf8"));
        if (!isCheckpoint(document, entry.length === 0) || summarize(document).length !== entry.length) return null;
        return { id: entry.id, savedAt: entry.savedAt, filePath: entry.filePath, document };
      } catch {
        return null;
      }
    });
  }

  public record(filePath: string, document: SequenceDocument): Promise<void> {
    return this.enqueue(filePath, () => this.write(filePath, document));
  }

  /** Runs after whatever is queued for this file, whether that succeeded or not. */
  private enqueue<T>(filePath: string, task: () => Promise<T>): Promise<T> {
    const key = this.key(filePath);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.queues.set(key, next);
    void next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    }).catch(() => undefined);
    return next;
  }

  private async write(filePath: string, document: SequenceDocument): Promise<void> {
    const directory = this.directory(filePath);
    await fs.mkdir(directory, { recursive: true });
    const index = await this.readIndex(filePath);

    const id = randomUUID();
    // A new blank document may omit the sequence. Persist it explicitly so a
    // damaged revision missing its contents cannot masquerade as a blank one.
    const contents = JSON.stringify(document.sequence === undefined && document.proteinSequence === undefined
      ? { ...document, sequence: "" } : document);
    await writeAtomically(this.revisionPath(filePath, id), contents);
    index.unshift({
      id,
      savedAt: new Date().toISOString(),
      filePath,
      ...summarize(document),
      bytes: Buffer.byteLength(contents)
    });

    let total = 0;
    const kept = index.filter((entry, position) => {
      total += entry.bytes;
      return position === 0 || (position < maximumRevisions && total <= maximumHistoryBytes);
    });
    await writeAtomically(this.indexPath(filePath), JSON.stringify(kept));
    await this.removeStrayFiles(filePath, kept);
  }

  /**
   * Deletes what the index no longer lists: revisions it dropped, a revision written just
   * before the app stopped and never indexed, a temporary file left by an interrupted write,
   * and an old single-file history that could not be removed when it was converted.
   */
  private async removeStrayFiles(filePath: string, kept: IndexEntry[]): Promise<void> {
    const wanted = new Set(["index.json", ...kept.map(({ id }) => `${id}.json`)]);
    const names = await fs.readdir(this.directory(filePath)).catch(() => [] as string[]);
    await Promise.all(names.filter((name) => !wanted.has(name)).map((name) =>
      fs.rm(path.join(this.directory(filePath), name), { force: true }).catch(() => undefined)
    ));
    await fs.rm(this.legacyPath(filePath), { force: true }).catch(() => undefined);
  }

  private async readIndex(filePath: string): Promise<IndexEntry[]> {
    let contents: string;
    try {
      contents = await fs.readFile(this.indexPath(filePath), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return (await this.migrateLegacy(filePath)) ?? this.rebuildIndex(filePath);
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(contents);
    } catch {
      parsed = undefined;
    }
    // Filtering invalid entries would make the next cleanup delete their revision files.
    if (Array.isArray(parsed) && parsed.length && parsed.every(isIndexEntry)) return parsed;
    return this.rebuildIndex(filePath);
  }

  /** A damaged index is rebuilt from the revision files beside it, newest first. */
  private async rebuildIndex(filePath: string): Promise<IndexEntry[]> {
    const directory = this.directory(filePath);
    const names = (await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    }))
      .filter((name) => name !== "index.json" && /^[\w-]+\.json$/.test(name));
    if (!names.length) return [];
    const entries: IndexEntry[] = [];
    for (const name of names) {
      try {
        const location = path.join(directory, name);
        const [contents, stats] = await Promise.all([fs.readFile(location, "utf8"), fs.stat(location)]);
        const document: unknown = JSON.parse(contents);
        if (!isCheckpoint(document)) continue;
        entries.push({
          id: name.slice(0, -".json".length),
          savedAt: stats.mtime.toISOString(),
          filePath,
          ...summarize(document),
          bytes: stats.size
        });
      } catch (error) {
        // A transient read failure must never commit an incomplete index.
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    const index = entries.slice(0, maximumRevisions);
    await writeAtomically(this.indexPath(filePath), JSON.stringify(index));
    return index;
  }

  /** Releases up to 2.4.0 kept every revision of a file in one pretty-printed JSON array. */
  private async migrateLegacy(filePath: string): Promise<IndexEntry[] | null> {
    const legacyPath = this.legacyPath(filePath);
    let revisions: DocumentRevision[];
    try {
      const parsed = JSON.parse(await fs.readFile(legacyPath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return null;
      revisions = parsed as DocumentRevision[];
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    await fs.mkdir(this.directory(filePath), { recursive: true });
    const index: IndexEntry[] = [];
    for (const revision of revisions.slice(0, maximumRevisions)) {
      // One entry that cannot be a file name of ours must not make the rest of the history unreadable.
      if (!revision || typeof revision.id !== "string" || !/^[\w-]+$/.test(revision.id) ||
          revision.id === "index" || !isCheckpoint(revision.document)) continue;
      const contents = JSON.stringify(revision.document);
      await writeAtomically(this.revisionPath(filePath, revision.id), contents);
      index.push({
        id: revision.id,
        savedAt: revision.savedAt,
        filePath: revision.filePath ?? filePath,
        ...summarize(revision.document),
        bytes: Buffer.byteLength(contents)
      });
    }
    await writeAtomically(this.indexPath(filePath), JSON.stringify(index));
    await fs.rm(legacyPath, { force: true }).catch(() => undefined);
    return index;
  }

  private legacyPath(filePath: string): string {
    return path.join(this.rootDirectory, `${this.key(filePath)}.json`);
  }

  private key(filePath: string): string {
    return createHash("sha256").update(filePath).digest("hex");
  }

  private directory(filePath: string): string {
    return path.join(this.rootDirectory, this.key(filePath));
  }

  private indexPath(filePath: string): string {
    return path.join(this.directory(filePath), "index.json");
  }

  private revisionPath(filePath: string, id: string): string {
    // Ids come from the index this service wrote; anything else is not a file name of ours.
    if (!/^[\w-]+$/.test(id)) throw new Error("Invalid revision id.");
    return path.join(this.directory(filePath), `${id}.json`);
  }
}

function isCheckpoint(value: unknown, knownEmpty = false): value is SequenceDocument {
  const parsed = sequenceDocumentSchema.safeParse(value);
  if (!parsed.success) return false;
  const { sequence, proteinSequence, isProtein } = parsed.data;
  return (knownEmpty || typeof sequence === "string" || typeof proteinSequence === "string") &&
    (isProtein === undefined || typeof isProtein === "boolean");
}

function summarize(document: SequenceDocument): Pick<RevisionSummary, "name" | "length" | "isProtein"> {
  const isProtein = document.isProtein === true;
  const sequence = isProtein ? document.proteinSequence ?? document.sequence : document.sequence;
  return { name: document.name ?? "", length: sequence?.length ?? 0, isProtein };
}

function isIndexEntry(value: unknown): value is IndexEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<IndexEntry>;
  return typeof entry.id === "string" && entry.id !== "index" && /^[\w-]+$/.test(entry.id) && typeof entry.savedAt === "string" &&
    typeof entry.filePath === "string" && typeof entry.isProtein === "boolean" && typeof entry.name === "string" &&
    typeof entry.length === "number" && typeof entry.bytes === "number" && entry.bytes >= 0;
}

async function writeAtomically(target: string, contents: string): Promise<void> {
  const temporaryPath = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporaryPath, contents, "utf8");
    await fs.rename(temporaryPath, target);
  } finally {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}
