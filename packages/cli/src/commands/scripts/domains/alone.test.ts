import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * Each file of the `domains` commands loads when it is the first module
 * imported. The family's layer takes the live Bunny DNS service from the
 * seam, which takes its tag from here: a cycle between them would show
 * only when one of these files happens to be loaded before the rest, as a
 * value that is `undefined` at import. So each is imported alone, in a
 * process of its own, where nothing else has been loaded yet.
 */
const FILES = [
  "add.ts",
  "list.ts",
  "remove.ts",
  "ssl.ts",
  "index.ts",
  "flow.ts",
  "live.ts",
  "bunny-dns.ts",
  "../hostnames/index.ts",
  "../create.ts",
  "../init.ts",
  "../browser-offer.ts",
] as const;

for (const file of FILES) {
  test(`domains/${file} loads on its own, first`, async () => {
    const path = join(import.meta.dir, file);
    const child = Bun.spawn(
      [process.execPath, "-e", `await import(${JSON.stringify(path)});`],
      {
        stdout: "pipe",
        stderr: "pipe",
        // Nothing of this process's environment but what finds the runtime: no key is handed to a child.
        env: { PATH: process.env.PATH ?? "", NO_COLOR: "1" },
      },
    );
    const [exit, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ]);
    expect([exit, stderr]).toEqual([0, ""]);
  });
}

test("the namespace holds the four commands in help's order, twice", async () => {
  const { scriptsDomainsNamespaces } = await import("./index.ts");
  const namespaces = scriptsDomainsNamespaces();
  expect(
    namespaces.map((namespace) => [namespace.command, namespace.describe]),
  ).toEqual([
    ["domains", "Manage custom domains for an Edge Script."],
    ["hostnames", false],
  ]);
  for (const namespace of namespaces) {
    const registered: unknown[] = [];
    const recorder = {
      command: (module: { command?: unknown }) => {
        registered.push(module.command);
        return recorder;
      },
    };
    try {
      if (typeof namespace.builder === "function") {
        Reflect.apply(namespace.builder, undefined, [recorder]);
      }
    } catch {
      // The builder goes on to group help options, which the recorder does not have.
    }
    expect(registered).toEqual([
      "add <domain> [id]",
      "ssl <domain> [id]",
      "list [id]",
      "remove <domain> [id]",
    ]);
  }
});
