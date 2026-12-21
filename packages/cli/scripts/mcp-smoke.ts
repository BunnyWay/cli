/**
 * Smoke test: start `bunny mcp` over stdio, list tools, make a few calls.
 * Prints how many bytes tools/list puts in an agent's context.
 *
 *   pnpm mcp:smoke [--mode agent|search|all] [--bin path/to/bunny]
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const mode = process.argv.includes("--mode") ? String(process.argv[process.argv.indexOf("--mode") + 1]) : "agent";

const calls: Record<string, ReadonlyArray<{ name: string; arguments: object }>> = {
  agent: [
    { name: "bunny_dns_zones_list", arguments: { perPage: 5, limit: 3 } },
    { name: "bunny_scripts_status", arguments: { id: 1 } },
    { name: "bunny_run", arguments: { tool: "bunny_countries_list" } },
  ],
  search: [
    { name: "bunny_search", arguments: { query: "add hostname to pull zone" } },
    { name: "bunny_describe", arguments: { tool: "bunny_pullzones_update" } },
  ],
  all: [
    { name: "bunny_dns_zones_list", arguments: { perPage: 5 } },
    { name: "bunny_dns_zones_get", arguments: {} },
  ],
};

const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const bin = arg("--bin");
const proc = spawn(
  bin ?? process.execPath,
  bin ? ["mcp", "--mode", mode] : [new URL("../src/bin.ts", import.meta.url).pathname, "mcp", "--mode", mode],
  {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, BUNNYNET_API_KEY: process.env.BUNNYNET_API_KEY ?? "not-a-real-key" },
  },
);

const messages = [
  {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } },
  },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ...(calls[mode] ?? []).map((params, index) => ({ jsonrpc: "2.0", id: 3 + index, method: "tools/call", params })),
];
for (const message of messages) proc.stdin.write(`${JSON.stringify(message)}\n`);

const pending = new Set([2, ...(calls[mode] ?? []).map((_, index) => 3 + index)]);
for await (const line of createInterface({ input: proc.stdout })) {
  const message = JSON.parse(line);
  pending.delete(message.id);
  if (message.id === 2) {
    const names: string[] = message.result.tools.map((tool: { name: string }) => tool.name);
    const shown = names.length > 12 ? `${names.slice(0, 12).join(", ")}, ...` : names.join(", ");
    console.log(`tools/list: ${names.length} tools, ${line.length} bytes\n  ${shown}`);
  } else if (message.id >= 3) {
    const call = calls[mode]?.[message.id - 3];
    const text = message.result?.content?.[0]?.text ?? JSON.stringify(message.error);
    console.log(`${call?.name}: ${text.length > 300 ? `${text.slice(0, 300)}...` : text}`);
  }
  if (pending.size === 0) break;
}
proc.kill();
