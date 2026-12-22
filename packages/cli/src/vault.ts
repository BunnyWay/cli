/**
 * The live `Vault` (`@bunny.net/domain`'s `kernel/ports/vault.ts`): the
 * connections `bunny stream import connect` saves on this machine.
 *
 * Values go to the OS keychain where there's one this CLI can reach with
 * a program it already has, through the `Process` port, the secret handed
 * over on standard input and never as an argument (`ps` would show it):
 *
 * - macOS: `security` (the login keychain). `security -i` reads its command
 *   from standard input, the value in hex (`-X`), then a
 *   `find-generic-password` without `-w` checks it's there.
 * - Linux: `secret-tool` (libsecret, the Secret Service: GNOME Keyring,
 *   KWallet), which reads the secret from standard input; when it's
 *   installed and a session bus answers.
 * - Windows: none. `cmdkey` takes the password as an argument, and the
 *   PowerShell modules that don't aren't installed by default, so values go
 *   to the file, under the user's profile.
 *
 * Elsewhere, or when the keychain refuses (no session bus, a locked keychain
 * with nobody to unlock it), or with `BUNNYNET_CONNECTION_STORE=file`, the
 * values go in the index file itself, written `0600` through the same safe
 * writer as the API key's config file. The index
 * (`$XDG_CONFIG_HOME/bunny/connections.json`, else `~/.config/bunny/`) always
 * lists each connection's source, name, when it was saved and where its
 * values are, so listing never touches the keychain. No native module:
 * the CLI is bundled into single binaries.
 */
import { writeFileSafely } from "@bunny.net/config";
import {
  type ConnectionRef,
  type ConnectionValues,
  formatRef,
  Process,
  type ProcessRequest,
  type SavedConnection,
  Vault,
  VaultFailed,
} from "@bunny.net/domain";
import { Effect, FileSystem, Layer, Option, Path, Redacted, Schema } from "effect";
import { optionalEnv } from "./config-file.ts";

/** The keychain items' service: every connection is an item of it, its account `source:name`. */
export const KEYCHAIN_SERVICE = "bunny.net-cli.connections";

/** A keychain reached through a program. Every call answers rather than fails: a refusal means "use the file". */
export interface Keychain {
  /** What `connections list` says the values are in. */
  readonly label: string;
  readonly save: (account: string, secret: Redacted.Redacted<string>) => ReadonlyArray<ProcessRequest>;
  readonly read: (account: string) => ProcessRequest;
  readonly remove: (account: string) => ProcessRequest;
}

const hex = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The keychain on `platform`, as the commands it takes; none where there isn't one this CLI can use safely. */
export const keychainFor = (platform: string): Keychain | undefined => {
  if (platform === "darwin") {
    return {
      label: "macOS Keychain",
      save: (account, secret) => [
        {
          command: "security",
          args: ["-i"],
          // The value in hex, on standard input: never an argument.
          input: Redacted.make(
            `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${account} -X ${hex(Redacted.value(secret))}\n`,
          ),
        },
        // `security -i` exits 0 whatever a command did: this checks the item is there (and prints no secret).
        { command: "security", args: ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account], readOnly: true },
      ],
      read: (account) => ({
        command: "security",
        args: ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"],
        readOnly: true,
      }),
      remove: (account) => ({
        command: "security",
        args: ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account],
      }),
    };
  }
  if (platform === "linux" || platform === "freebsd" || platform === "openbsd") {
    return {
      label: "Secret Service",
      save: (account, secret) => [
        {
          command: "secret-tool",
          args: [
            "store",
            "--label",
            `bunny.net CLI connection ${account}`,
            "service",
            KEYCHAIN_SERVICE,
            "account",
            account,
          ],
          input: secret,
        },
      ],
      read: (account) => ({
        command: "secret-tool",
        args: ["lookup", "service", KEYCHAIN_SERVICE, "account", account],
        readOnly: true,
      }),
      remove: (account) => ({
        command: "secret-tool",
        args: ["clear", "service", KEYCHAIN_SERVICE, "account", account],
      }),
    };
  }
  return undefined;
};

const Entry = Schema.Struct({
  source: Schema.String,
  name: Schema.String,
  savedAt: Schema.String,
  /** `keychain`: the values are in this platform's keychain. `file`: they're here, in `values`. */
  store: Schema.Literals(["keychain", "file"]),
  values: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
type Entry = typeof Entry.Type;
const Index = Schema.Struct({ connections: Schema.Array(Entry) });
const decodeIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(Index));

/** The index's path: `$XDG_CONFIG_HOME/bunny/connections.json`, else under `~/.config`. */
export const connectionsPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  const xdg = yield* optionalEnv("XDG_CONFIG_HOME");
  const home = (yield* optionalEnv("HOME")) ?? (yield* optionalEnv("USERPROFILE"));
  const base = xdg ?? (home ? path.join(home, ".config") : undefined);
  if (!base) {
    return yield* new VaultFailed({
      reason: "There's nowhere to keep connections: neither HOME nor XDG_CONFIG_HOME is set",
    });
  }
  return path.join(base, "bunny", "connections.json");
});

/** Values as the keychain holds them: base64 of their JSON, so any keychain hands back exactly what it got. */
const encodeValues = (values: ConnectionValues) =>
  Redacted.make(btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(values)))));
const decodeValues = (text: string): ConnectionValues | undefined => {
  try {
    const bytes = Uint8Array.from(atob(text.trim()), (char) => char.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed !== null && typeof parsed === "object" ? (parsed as ConnectionValues) : undefined;
  } catch {
    return undefined;
  }
};

/** The vault over a keychain (if any) and the index file, through `Process` and Effect's `FileSystem`. */
export const vaultOver = (platform: string): Layer.Layer<Vault, never, Process | FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    Vault,
    Effect.gen(function* () {
      const processes = yield* Process;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const keychain = keychainFor(platform);
      const provided = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
        effect.pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path));
      const failed = (file: string) => (error: { readonly message: string }) =>
        new VaultFailed({ reason: `Couldn't use ${file}: ${error.message}` });

      const where = (entry: Entry, file: string) =>
        entry.store === "keychain" && keychain ? keychain.label : `file ${file}`;

      const readIndex = Effect.gen(function* () {
        const file = yield* provided(connectionsPath);
        const text = yield* fs.readFileString(file).pipe(Effect.option);
        if (Option.isNone(text)) return { file, entries: [] as ReadonlyArray<Entry> };
        const index = yield* decodeIndex(text.value).pipe(
          Effect.mapError(
            () =>
              new VaultFailed({
                reason: `${file} isn't a connections file this CLI can read`,
                hint: "Move it aside and save your connections again.",
              }),
          ),
        );
        return { file, entries: index.connections };
      });

      const writeIndex = (file: string, entries: ReadonlyArray<Entry>) =>
        provided(
          Effect.gen(function* () {
            const directory = path.dirname(file);
            if (!(yield* fs.exists(directory))) yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
            // It may hold values (the file store), so it's readable by you only, whatever it was.
            yield* writeFileSafely(file, `${JSON.stringify({ connections: entries }, null, 2)}\n`, {
              mode: 0o600,
              exactMode: true,
            });
          }),
        ).pipe(Effect.mapError(failed(file)));

      /** Run a keychain command: its output when it exited 0, none otherwise (including when it isn't installed). */
      const attempt = (request: ProcessRequest) =>
        processes.run({ ...request, io: "capture" }).pipe(
          Effect.map((result) => (result.exitCode === 0 ? Option.some(result.stdout) : Option.none())),
          Effect.orElseSucceed(() => Option.none<string>()),
        );

      const toKeychain = (account: string, secret: Redacted.Redacted<string>) =>
        Effect.gen(function* () {
          if (!keychain || (yield* optionalEnv("BUNNYNET_CONNECTION_STORE")) === "file") return false;
          for (const request of keychain.save(account, secret)) {
            if (Option.isNone(yield* attempt(request))) return false;
          }
          return true;
        });

      const others = (entries: ReadonlyArray<Entry>, ref: ConnectionRef) =>
        entries.filter((entry) => entry.source !== ref.source || entry.name !== ref.name);
      const find = (entries: ReadonlyArray<Entry>, ref: ConnectionRef) =>
        entries.find((entry) => entry.source === ref.source && entry.name === ref.name);

      return {
        save: (ref, values) =>
          Effect.gen(function* () {
            const { file, entries } = yield* readIndex;
            const account = formatRef(ref);
            const inKeychain = yield* toKeychain(account, encodeValues(Redacted.value(values)));
            const previous = find(entries, ref);
            // Saved to the file this time: a copy left in the keychain from before goes.
            if (!inKeychain && previous?.store === "keychain" && keychain) yield* attempt(keychain.remove(account));
            const entry: Entry = {
              source: ref.source,
              name: ref.name,
              savedAt: new Date().toISOString(),
              store: inKeychain ? "keychain" : "file",
              ...(inKeychain ? {} : { values: { ...Redacted.value(values) } }),
            };
            yield* writeIndex(file, [...others(entries, ref), entry]);
            return { source: entry.source, name: entry.name, savedAt: entry.savedAt, store: where(entry, file) };
          }),
        read: (ref) =>
          Effect.gen(function* () {
            const { entries } = yield* readIndex;
            const entry = find(entries, ref);
            if (!entry) return undefined;
            if (entry.store === "file") return Redacted.make<ConnectionValues>(entry.values ?? {});
            const answer = keychain ? yield* attempt(keychain.read(formatRef(ref))) : Option.none<string>();
            const values = Option.isSome(answer) ? decodeValues(answer.value) : undefined;
            if (!values) {
              return yield* new VaultFailed({
                reason: `Couldn't read the connection ${formatRef(ref)} from ${keychain?.label ?? "the keychain"}`,
                hint: `Unlock it, or save the connection again: \`bunny stream import connect ${ref.source} --name ${ref.name}\`.`,
              });
            }
            return Redacted.make(values);
          }),
        list: () =>
          Effect.map(readIndex, ({ file, entries }) =>
            entries
              .map(
                (entry): SavedConnection => ({
                  source: entry.source,
                  name: entry.name,
                  savedAt: entry.savedAt,
                  store: where(entry, file),
                }),
              )
              .sort((a, b) => formatRef(a).localeCompare(formatRef(b))),
          ),
        remove: (ref) =>
          Effect.gen(function* () {
            const { file, entries } = yield* readIndex;
            const entry = find(entries, ref);
            if (!entry) return false;
            if (entry.store === "keychain" && keychain) yield* attempt(keychain.remove(formatRef(ref)));
            yield* writeIndex(file, others(entries, ref));
            return true;
          }),
      };
    }),
  );

/** The vault on this machine's platform. */
export const vaultLive = vaultOver(process.platform);
