import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { DocumentRevision, RevisionSummary, SequenceDocument } from "@ove/contracts";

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
  /** Records for the same file run one after another, so none overwrites another's index. */
  private readonly queues = new Map<string, Promise<unknown>>();

  public constructor(private readonly rootDirectory: string) {}

  public async list(filePath: string): Promise<RevisionSummary[]> {
    await this.queues.get(this.key(filePath));
    return (await this.readIndex(filePath)).map(({ bytes: _bytes, ...summary }) => summary);
  }

  public async get(filePath: string, revisionId: string): Promise<DocumentRevision | null> {
    await this.queues.get(this.key(filePath));
    const entry = (await this.readIndex(filePath)).find(({ id }) => id === revisionId);
    if (!entry) return null;
    try {
      const document = JSON.parse(await fs.readFile(this.revisionPath(filePath, entry.id), "utf8")) as SequenceDocument;
      return { id: entry.id, savedAt: entry.savedAt, filePath: entry.filePath, document };
    } catch {
      return null;
    }
  }

  public record(filePath: string, document: SequenceDocument): Promise<void> {
    const key = this.key(filePath);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.write(filePath, document));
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
    const contents = JSON.stringify(document);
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
    const keptIds = new Set(kept.map((entry) => entry.id));
    await Promise.all(index.filter((entry) => !keptIds.has(entry.id)).map((entry) =>
      fs.rm(this.revisionPath(filePath, entry.id), { force: true }).catch(() => undefined)
    ));
  }

  private async readIndex(filePath: string): Promise<IndexEntry[]> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.indexPath(filePath), "utf8")) as unknown;
      return Array.isArray(parsed) ? parsed.filter(isIndexEntry) : [];
    } catch {
      return this.migrateLegacy(filePath);
    }
  }

  /** Releases up to 2.4.0 kept every revision of a file in one pretty-printed JSON array. */
  private async migrateLegacy(filePath: string): Promise<IndexEntry[]> {
    const legacyPath = path.join(this.rootDirectory, `${this.key(filePath)}.json`);
    let revisions: DocumentRevision[];
    try {
      const parsed = JSON.parse(await fs.readFile(legacyPath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return [];
      revisions = parsed as DocumentRevision[];
    } catch {
      return [];
    }
    await fs.mkdir(this.directory(filePath), { recursive: true });
    const index: IndexEntry[] = [];
    for (const revision of revisions.slice(0, maximumRevisions)) {
      // One entry that cannot be a file name of ours must not make the rest of the history unreadable.
      if (!revision || typeof revision.id !== "string" || !/^[\w-]+$/.test(revision.id) || !revision.document) continue;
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

function summarize(document: SequenceDocument): Pick<RevisionSummary, "name" | "length" | "isProtein"> {
  const isProtein = document.isProtein === true;
  const sequence = isProtein ? document.proteinSequence ?? document.sequence : document.sequence;
  return { name: document.name ?? "", length: sequence?.length ?? 0, isProtein };
}

function isIndexEntry(value: unknown): value is IndexEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<IndexEntry>;
  return typeof entry.id === "string" && /^[\w-]+$/.test(entry.id) && typeof entry.savedAt === "string" &&
    typeof entry.bytes === "number";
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
