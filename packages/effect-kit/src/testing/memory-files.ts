import { posix } from "node:path";

export interface MemoryFile {
  readonly content: string;
  readonly mode: number;
}

const MAX_LINK_DEPTH = 40;

/**
 * A file tree held in memory, with symbolic links, for in-memory adapters
 * and their tests. Paths are absolute and POSIX-shaped. A directory exists
 * when something lives under it.
 */
export class MemoryFiles {
  readonly #files = new Map<string, MemoryFile>();
  readonly #links = new Map<string, string>();

  constructor(readonly cwd: string = "/work") {}

  /** Put a file at `path`, following links, as a program writing there would. */
  write(path: string, content: string, mode = 0o644): void {
    this.#files.set(this.resolve(path), { content, mode });
  }

  /** Make `path` a symbolic link to `target` (absolute, or relative to the link's directory). */
  link(path: string, target: string): void {
    const parent = this.resolve(posix.dirname(path));
    this.#links.set(posix.join(parent, posix.basename(path)), target);
  }

  /** The file at `path`, following links. */
  read(path: string): MemoryFile | undefined {
    return this.#files.get(this.resolve(path));
  }

  /** `path` with every link on the way followed, but not one at `path` itself. */
  #entry(path: string): string {
    const absolute = posix.resolve(this.cwd, path);
    return posix.join(
      this.resolve(posix.dirname(absolute)),
      posix.basename(absolute),
    );
  }

  /** Whether `path` itself is a symbolic link. */
  isLink(path: string): boolean {
    return this.#links.has(this.#entry(path));
  }

  /** Whether anything is at `path`: a file, a directory, or a link, wherever it leads. */
  exists(path: string): boolean {
    return (
      this.isLink(path) ||
      this.#files.has(this.resolve(path)) ||
      this.isDirectory(path)
    );
  }

  /** Remove what is at `path` and all under it. A link, at `path` or under it, is removed as a link: what it points at stays. */
  removeTree(path: string): void {
    const entry = this.#entry(path);
    if (this.#links.delete(entry)) return;
    const prefix = `${entry}/`;
    for (const held of [this.#files, this.#links]) {
      for (const key of [...held.keys()]) {
        if (key === entry || key.startsWith(prefix)) held.delete(key);
      }
    }
  }

  /** Whether `path` is a directory: something lives under it. */
  isDirectory(path: string): boolean {
    const prefix = `${this.resolve(path)}/`;
    for (const held of [this.#files, this.#links]) {
      for (const key of held.keys()) {
        if (key.startsWith(prefix)) return true;
      }
    }
    return false;
  }

  /** The entries directly under the directory at `path` (links on the way followed), each by its own name: a link is a link, whatever it points at. In no order. */
  entries(path: string): ReadonlyArray<{
    readonly name: string;
    readonly kind: "directory" | "link" | "file";
  }> {
    const prefix = `${this.resolve(path)}/`;
    const found = new Map<string, "directory" | "link" | "file">();
    for (const [held, kind] of [
      [this.#files, "file"],
      [this.#links, "link"],
    ] as const) {
      for (const key of held.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const cut = rest.indexOf("/");
        if (cut === -1) found.set(rest, kind);
        else if (!found.has(rest.slice(0, cut))) {
          found.set(rest.slice(0, cut), "directory");
        }
      }
    }
    return [...found].map(([name, kind]) => ({ name, kind }));
  }

  /** Whether a file stands where a directory on the way to `path` should be. */
  blockedByFile(path: string): boolean {
    let directory = posix.dirname(this.resolve(path));
    while (directory !== "/") {
      if (this.#files.has(directory)) return true;
      directory = posix.dirname(directory);
    }
    return false;
  }

  /** Remove the file at `path`, following links. Resolves with whether it existed. */
  remove(path: string): boolean {
    return this.#files.delete(this.resolve(path));
  }

  /** Where `path` really is once every link on the way is followed. */
  resolve(path: string, depth = 0): string {
    if (depth > MAX_LINK_DEPTH) {
      throw new Error(`Too many levels of symbolic links: ${path}`);
    }
    let current = "/";
    for (const part of posix.resolve(this.cwd, path).split("/")) {
      if (part === "") continue;
      const next = posix.join(current, part);
      const target = this.#links.get(next);
      current =
        target === undefined
          ? next
          : this.resolve(posix.resolve(current, target), depth + 1);
    }
    return current;
  }
}
