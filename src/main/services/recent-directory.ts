import { existsSync, promises as fs } from "node:fs";
import path from "node:path";

/**
 * The folder the user last opened, saved or exported a file in. File dialogs start there
 * instead of always starting in Downloads, and it is kept between launches.
 */
export class RecentDirectory {
  private directory: string | undefined;
  private writes = Promise.resolve();

  public constructor(private readonly statePath: string) {}

  public async load(): Promise<void> {
    try {
      const stored = JSON.parse(await fs.readFile(this.statePath, "utf8")) as { directory?: unknown };
      if (typeof stored.directory === "string" && path.isAbsolute(stored.directory)) this.directory = stored.directory;
    } catch {
      // Nothing remembered yet, or an unreadable file: dialogs fall back to their defaults.
    }
  }

  /** The remembered folder, unless it has been moved, deleted or unmounted since. */
  public current(): string | undefined {
    return this.directory && existsSync(this.directory) ? this.directory : undefined;
  }

  /** Remembers the folder that holds `filePath`. Failing to store it never fails the caller. */
  public remember(filePath: string): Promise<void> {
    const directory = path.dirname(path.resolve(filePath));
    if (directory === this.directory) return this.writes;
    this.directory = directory;
    this.writes = this.writes.then(() => this.persist(directory));
    return this.writes;
  }

  private async persist(directory: string): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.statePath), { recursive: true });
      await fs.writeFile(this.statePath, JSON.stringify({ directory }, null, 2), "utf8");
    } catch (error) {
      console.warn(`Could not remember the last used folder: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
