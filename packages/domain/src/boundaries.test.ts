/**
 * The layering rules from docs/architecture.md, checked on every run, so a
 * review doesn't have to. Each business object folder has the same four
 * files, and each may import only what its layer allows. A layer too big for
 * one file may be a folder of that name instead (`apps/usecases/`): its files
 * are held to the layer's rule and may import each other, and importing one
 * of them is importing the layer.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { describe, expect, test } from "vitest";

const root = new URL(".", import.meta.url).pathname;

const sources = (readdirSync(root, { recursive: true }) as Array<string>)
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  // Generated from the IR: Schemas and types only, checked by `pnpm generate` leaving no diff.
  .filter((file) => !file.startsWith("generated/"))
  .map((file) => ({
    file: relative(root, join(root, file)),
    imports: [...readFileSync(join(root, file), "utf8").matchAll(/(?:from|import)\s+"([^"]+)"/g)].map(
      (match) => match[1] ?? "",
    ),
  }));

/** The layer a file belongs to: its name, or the folder it's in within the object's folder. */
const layerOf = (file: string) => {
  const [, first, second] = file.split("/");
  return second === undefined ? first : `${first}.ts`;
};

/**
 * A relative import as written from the object's folder, so a layer's folder is held to the same rule:
 * `../model/images.ts` from `apps/usecases/deploy.ts` is `./model.ts`.
 */
const fromObject = (file: string, from: string) => {
  if (!from.startsWith(".")) return from;
  const objectFolder = file.split("/")[0] ?? "";
  const resolved = posix.relative(objectFolder, posix.join(posix.dirname(file), from));
  if (resolved.startsWith(".")) return resolved;
  const [first, second] = resolved.split("/");
  return second === undefined ? `./${first}` : `./${first}.ts`;
};

/** What each layer may import. Relative imports are listed by file name. */
const rules: Record<string, (from: string) => boolean> = {
  // The business object: types, brands and invariants. Pure: Effect's Schema, shared ids, and what the IR
  // declares for it (generated tiers and invariants, checked with the kernel's rule helpers), and the published
  // framework detection, which is pure too.
  "model.ts": (from) =>
    [
      "effect",
      "@bunny.net/framework-detector",
      "../kernel/ids.ts",
      "../kernel/input.ts",
      "../generated/inputs.ts",
    ].includes(from),
  // Resources to the business object. The only file that knows the wire shapes.
  "mapping.ts": (from) =>
    from === "effect" ||
    from.startsWith("@bunny.net/api-client-effect-v4-") ||
    from === "@bunny.net/stream-import/source" ||
    ["./model.ts", "../kernel/ids.ts", "../kernel/errors.ts"].includes(from),
  // Use cases: talk to the API only through the ports, never a client or `execute`. Another business
  // object is reused through its public index (a site creates its storage zone), never its internals.
  "usecases.ts": (from) =>
    from === "effect" ||
    // Reading another video platform is these packages'; their requests go through the `Web` port.
    /^@bunny\.net\/stream-import(\/source|-[a-z0-9]+)$/.test(from) ||
    /^\.\.\/[a-z-]+\/index\.ts$/.test(from) ||
    [
      "./model.ts",
      "./mapping.ts",
      "../kernel/ids.ts",
      "../kernel/errors.ts",
      "../kernel/dotenv.ts",
      "../kernel/project.ts",
      "../kernel/ports/index.ts",
      "../kernel/wait.ts",
      "../generated/inputs.ts",
    ].includes(from) ||
    from === "@bunny.net/catalogue",
};

describe("domain boundaries", () => {
  test("no Node, no interface code: the domain runs on Edge Scripting and knows nothing of the CLI or MCP", () => {
    const offending = sources.flatMap(({ file, imports }) =>
      imports
        .filter((from) => from.startsWith("node:") || /^@bunny\.net\/(cli|mcp)\b/.test(from) || from === "effect/cli")
        .map((from) => `${file} imports ${from}`),
    );
    expect(offending).toEqual([]);
  });

  test("each layer of a business object imports only what its layer allows", () => {
    const offending = sources.flatMap(({ file, imports }) => {
      if (file.startsWith("kernel/") || !file.includes("/")) return [];
      const layer = layerOf(file);
      const rule = rules[layer ?? ""];
      if (!rule) return [];

      // A layer split into a folder: its files may import each other.
      return imports
        .map((from) => ({ from, as: fromObject(file, from) }))
        .filter(({ as }) => as !== `./${layer}` && !rule(as))
        .map(({ from }) => `${file} imports ${from}`);
    });
    expect(offending).toEqual([]);
  });

  test("use cases reach the API through the Resources port only", () => {
    const offending = sources
      .filter(({ file }) => file.includes("/") && layerOf(file) === "usecases.ts")
      .flatMap(({ file }) => {
        const code = readFileSync(join(root, file), "utf8");

        return ["runCommand", "execute(", "clientLayer", "HttpClient"]
          .filter((name) => code.includes(name))
          .map((name) => `${file} uses ${name}`);
      });
    expect(offending).toEqual([]);
  });

  test("handlers take what the generated Schemas decoded, never casting an id or re-reading input", () => {
    const offending = sources
      .filter(({ file }) => file.endsWith("index.ts") && file.includes("/") && !file.startsWith("kernel/"))
      .flatMap(({ file }) => {
        const code = readFileSync(join(root, file), "utf8");
        return [/\bid as\b/, /\binput as\b/, /\binput\.\w+ ===/, /typeof input\./]
          .filter((pattern) => pattern.test(code))
          .map((pattern) => `${file} matches ${pattern}`);
      });
    expect(offending).toEqual([]);
  });

  test("every business object folder has the four files", () => {
    const folders = new Set(
      sources
        .filter(({ file }) => file.includes("/") && !file.startsWith("kernel/"))
        .map(({ file }) => file.split("/")[0]),
    );
    for (const folder of folders) {
      const files = new Set(
        sources.filter(({ file }) => file.startsWith(`${folder}/`)).map(({ file }) => layerOf(file)),
      );
      expect([...files].sort(), folder).toEqual(["index.ts", "mapping.ts", "model.ts", "usecases.ts"]);
    }
  });
});
