/**
 * Network guard for snapshot runs: nothing but the loopback fake API may be
 * reached. Every attempt is logged, so a refused attempt shows up in the
 * scenario's feature snapshot instead of silently reaching the internet.
 *
 * It judges the address, never a name: a hostname is refused without being
 * resolved, so `localhost` is refused too. Redirects are refused, because the
 * target of one is chosen by the server.
 *
 * Known gap: `Bun.fetch` is read-only and cannot be replaced; the CLI calls
 * the global `fetch` everywhere (0 uses of `Bun.fetch` in `src/`).
 *
 * Known gap: `node:http` reached through a named import (`import { request }
 * from "node:http"`) or `new http.ClientRequest` keeps the original; only the
 * default import is replaced (0 uses in `src/` today). An HTTP client added
 * later is checked against this list first.
 *
 * Known gap: DNS. The resolver methods are replaced on their objects, but
 * `core/hostnames/dns.ts` imports `resolve4` and `resolveCname` by name, and
 * a named import of a built-in keeps the original (measured). So no snapshot
 * scenario, in either harness, enters the DNS wait, which is where those two
 * are called. The Bunny DNS lookup is another matter: its nameserver check
 * goes through a `Resolver` object, which is replaced, so a scenario may
 * enter it (the `domains add` scenarios at a terminal do) and its lookups
 * are refused and logged. The scenario files say which is which.
 *
 * This file imports nothing from the CLI: it is preloaded before it.
 */
import dgram from "node:dgram";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import { appendFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

export type GuardSink = (line: string) => void;

const LOOPBACK = "127.0.0.1";

export class NetworkRefused extends Error {
  constructor(target: string) {
    // Wording matters: the CLI's TLS probe classifies an error by its text.
    super(`snapshot guard: no route to ${target}`);
    this.name = "NetworkRefused";
  }
}

function hostOf(input: unknown): { host: string; port: string } {
  if (typeof input === "string" || input instanceof URL) {
    const url = new URL(String(input));
    return {
      host: url.hostname,
      port: url.port || (url.protocol === "https:" ? "443" : "80"),
    };
  }
  if (input instanceof Request) return hostOf(input.url);
  return { host: "unknown", port: "0" };
}

function connectTarget(args: unknown[]): { host: string; port: string } {
  // Bun hands `Socket.prototype.connect` its arguments already normalised: `[[options, callback]]`.
  if (Array.isArray(args[0])) return connectTarget(args[0]);
  const [first, second] = args;
  if (first && typeof first === "object" && !Array.isArray(first)) {
    const options = first as {
      host?: string;
      hostname?: string;
      port?: number;
      path?: string;
    };
    if (options.path) return { host: `unix:${options.path}`, port: "0" };
    return {
      host: options.host ?? options.hostname ?? "localhost",
      port: String(options.port ?? 0),
    };
  }
  if (typeof first === "number") {
    return {
      host: typeof second === "string" ? second : "localhost",
      port: String(first),
    };
  }
  if (typeof first === "string") return { host: `unix:${first}`, port: "0" };
  return { host: "unknown", port: "0" };
}

/**
 * Install the guard on this process. Returns a function that removes it.
 * `sink` receives one line per attempt: `allow|refuse <kind> <host>:<port>`.
 */
export function installGuard(sink: GuardSink): () => void {
  const check = (kind: string, host: string, port: string): void => {
    const allowed = host === LOOPBACK;
    sink(`${allowed ? "allow" : "refuse"} ${kind} ${host}:${port}`);
    if (!allowed) throw new NetworkRefused(`${host}:${port}`);
  };

  const originalFetch = globalThis.fetch;
  const guardedFetch = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const { host, port } = hostOf(input);
    check("fetch", host, port);
    const wanted =
      init?.redirect ?? (input instanceof Request ? input.redirect : "follow");
    const response = await originalFetch(input, {
      ...init,
      redirect: "manual",
    });
    if (
      wanted !== "manual" &&
      response.status >= 300 &&
      response.status < 400
    ) {
      sink(`refuse redirect ${host}:${port}`);
      throw new NetworkRefused(`a redirect from ${host}:${port}`);
    }
    return response;
  };
  globalThis.fetch = Object.assign(guardedFetch, originalFetch);

  // Other ways out that the CLI does not use today; guarded so that a future use is refused, not missed.
  const restoreOthers: Array<() => void> = [];
  const replace = (
    target: Record<string, unknown>,
    name: string,
    make: (original: (...args: unknown[]) => unknown) => unknown,
  ) => {
    const original = target[name];
    if (typeof original !== "function") return;
    try {
      target[name] = make(original as (...args: unknown[]) => unknown);
      restoreOthers.push(() => {
        target[name] = original;
      });
    } catch {
      sink(`note ${name} could not be guarded`);
    }
  };
  replace(
    Bun as unknown as Record<string, unknown>,
    "udpSocket",
    (original) =>
      (options: { connect?: { hostname?: string; port?: number } }) => {
        check(
          "udp",
          options?.connect?.hostname ?? "unknown",
          String(options?.connect?.port ?? 0),
        );
        return original(options);
      },
  );
  for (const module of [http, https] as unknown as Array<
    Record<string, unknown>
  >) {
    for (const name of ["request", "get"]) {
      replace(module, name, (original) => (...args: unknown[]) => {
        const first = args[0];
        const target =
          typeof first === "string" || first instanceof URL
            ? hostOf(first)
            : connectTarget([first]);
        check("http", target.host, target.port);
        return original(...args);
      });
    }
  }
  const OriginalWebSocket = globalThis.WebSocket;
  if (OriginalWebSocket) {
    globalThis.WebSocket = new Proxy(OriginalWebSocket, {
      construct(target, args) {
        const { host, port } = hostOf(String(args[0]).replace(/^ws/, "http"));
        check("websocket", host, port);
        return Reflect.construct(target, args);
      },
    });
    restoreOthers.push(() => {
      globalThis.WebSocket = OriginalWebSocket;
    });
  }

  const originalSocketConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(
    this: net.Socket,
    ...args: unknown[]
  ) {
    const { host, port } = connectTarget(args);
    check("net", host, port);
    return (originalSocketConnect as (...a: unknown[]) => net.Socket).apply(
      this,
      args,
    );
  } as typeof net.Socket.prototype.connect;

  const originalTlsConnect = tls.connect;
  (tls as { connect: unknown }).connect = (...args: unknown[]) => {
    const { host, port } = connectTarget(args);
    check("tls", host, port);
    return (originalTlsConnect as (...a: unknown[]) => tls.TLSSocket)(...args);
  };

  const originalBunConnect = Bun.connect;
  let bunConnectPatched = false;
  try {
    (Bun as { connect: unknown }).connect = (options: {
      hostname?: string;
      port?: number;
      unix?: string;
    }) => {
      check(
        "bun-connect",
        options.unix ? `unix:${options.unix}` : (options.hostname ?? "unknown"),
        String(options.port ?? 0),
      );
      return (originalBunConnect as (o: unknown) => unknown)(options);
    };
    bunConnectPatched = true;
  } catch {
    sink("note bun-connect could not be guarded");
  }

  const originalSend = dgram.Socket.prototype.send;
  dgram.Socket.prototype.send = function guardedSend(
    this: dgram.Socket,
    ...args: unknown[]
  ) {
    const address = args.find(
      (arg, index) => index > 0 && typeof arg === "string",
    );
    const port = args.find(
      (arg, index) => index > 0 && typeof arg === "number",
    );
    check("udp", String(address ?? "unknown"), String(port ?? 0));
    return (originalSend as (...a: unknown[]) => void).apply(this, args);
  } as typeof dgram.Socket.prototype.send;

  // Best effort: the resolver methods the CLI calls. Queries sent below these are not seen.
  const restoreDns: Array<() => void> = [];
  for (const target of [
    dnsPromises.Resolver.prototype,
    dns.Resolver.prototype,
    dnsPromises,
    dns,
  ] as unknown as Array<Record<string, unknown>>) {
    for (const name of Object.getOwnPropertyNames(target)) {
      const original = target[name];
      if (!/^(resolve|lookup|reverse)/.test(name)) continue;
      if (typeof original !== "function") continue;
      try {
        target[name] = (...args: unknown[]) => {
          const host = typeof args[0] === "string" ? args[0] : "unknown";
          sink(`refuse dns ${host}`);
          throw new NetworkRefused(`a resolver for ${host}`);
        };
        restoreDns.push(() => {
          target[name] = original;
        });
      } catch {
        // A read-only export: left unguarded.
      }
    }
  }

  return () => {
    for (const restore of restoreDns) restore();
    for (const restore of restoreOthers) restore();
    globalThis.fetch = originalFetch;
    net.Socket.prototype.connect = originalSocketConnect;
    (tls as { connect: unknown }).connect = originalTlsConnect;
    if (bunConnectPatched) {
      (Bun as { connect: unknown }).connect = originalBunConnect;
    }
    dgram.Socket.prototype.send = originalSend;
  };
}

/** A sink that appends to a file, for a spawned process. */
export function fileSink(path: string): GuardSink {
  return (line) => appendFileSync(path, `${line}\n`);
}
