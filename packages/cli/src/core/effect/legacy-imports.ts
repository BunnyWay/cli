/**
 * What commands on the Effect bridge still import from the old stack.
 *
 * `boundary.test.ts` compares this list with the imports it finds, both
 * ways: an import from a guarded module that is not listed fails, and a
 * listed import that is gone fails until its entry is removed. So the list
 * only shrinks, and it is the whole of what is left to migrate.
 *
 * Each listed import carries a `// TODO(effect-migration):` comment on the
 * line above it, in its file.
 */
export interface LegacyImport {
  /** The importing file, relative to `packages/cli/src`. */
  readonly file: string;
  /** The module specifier, as written. */
  readonly module: string;
  /** The exported name imported, never an alias. */
  readonly symbol: string;
  /** Why it stays, and what removes it. */
  readonly reason: string;
}

export const LEGACY_IMPORTS: ReadonlyArray<LegacyImport> = [
  {
    file: "commands/scripts/family.ts",
    module: "@/core/hostnames/client.ts",
    symbol: "probeTlsCertificate",
    reason:
      "The HTTPS handshake check after a certificate is issued, behind the TlsProbe service. It reads no account and writes nothing. Rewritten when `domains add` moves.",
  },
];
