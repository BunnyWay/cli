import { Catalogue, type CommandMeta } from "./catalogue.ts";

const SYNONYMS: Record<string, ReadonlyArray<string>> = {
  cdn: ["pullzones"],
  zone: ["pullzones", "dns", "storage"],
  cache: ["purge"],
  video: ["stream"],
  bucket: ["storage"],
  domain: ["dns", "hostnames"],
  record: ["records"],
  remove: ["delete"],
  add: ["create"],
  show: ["get", "status"],
};

/** Anything search can find: a generated command, or a business object's action. */
export interface Searchable {
  readonly path: ReadonlyArray<string>;
  readonly tool: string;
  readonly summary: string;
  /** More words to match: a description, an HTTP path. */
  readonly text?: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  /** Generated commands only. */
  readonly method?: string;
}

/** One search result, as `bunny search` prints it and `bunny_search` returns it. */
export interface SearchHit {
  readonly command: string;
  readonly tool: string;
  readonly summary: string;
  readonly method?: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
}

const terms = (query: string) =>
  query
    .toLowerCase()
    .split(/[\s_\-.]+/)
    .filter(Boolean)
    .flatMap((term) => [term, ...(SYNONYMS[term] ?? [])]);

const score = (entry: Searchable, words: ReadonlyArray<string>) => {
  const path = entry.path.join(" ");
  const text = `${entry.summary} ${entry.text ?? ""}`.toLowerCase();

  return words.reduce((total, word) => {
    if (entry.path.includes(word)) return total + 5;
    if (path.includes(word)) return total + 3;
    if (text.includes(word)) return total + 1;

    return total;
  }, 0);
};

/** A generated command, as search sees it. */
export const searchableCommand = (command: CommandMeta): Searchable => ({
  path: command.path,
  tool: command.tool,
  summary: command.summary,
  text: `${command.description ?? ""} ${command.httpPath}`,
  readOnly: command.readOnly,
  destructive: command.destructive,
  method: command.method,
});

/** Rank entries for a free-text query. Cheap, deterministic, good enough for agents. */
export const rank = <A extends Searchable>(entries: ReadonlyArray<A>, query: string, limit = 10): ReadonlyArray<A> => {
  const words = terms(query);

  return entries
    .map((entry) => ({ entry, score: score(entry, words) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry }) => entry);
};

/** A ranked entry as a result. */
export const toHit = (entry: Searchable): SearchHit => ({
  command: `bunny ${entry.path.join(" ")}`,
  tool: entry.tool,
  summary: entry.summary,
  ...(entry.method ? { method: entry.method } : {}),
  readOnly: entry.readOnly,
  destructive: entry.destructive,
});

/** Rank generated commands alone. The interfaces search business-object actions too (`@bunny.net/domain`'s `discovery`). */
export const searchCommands = (query: string, limit = 10): ReadonlyArray<SearchHit> =>
  rank(Catalogue.commands.map(searchableCommand), query, limit).map(toHit);
