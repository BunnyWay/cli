/** What the root needs of a native leaf to refuse a flag, without loading its parser. */
export interface LeafFlags {
  /** The flag names it takes besides the globals, negations included. */
  readonly flags: ReadonlyArray<string>;
}

/** Flags on the command line that neither the leaf nor the globals take, without their dashes, as yargs reported them. */
export const unknownFlags = (
  leaf: LeafFlags,
  rest: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const known = new Set([...leaf.flags, "help", "h", "version", "V"]);
  const end = rest.indexOf("--");
  return (end === -1 ? rest : rest.slice(0, end))
    .filter((token) => token.startsWith("-") && token !== "-")
    .map((token) => token.replace(/^--?/, "").split("=")[0] ?? "")
    .filter((name) => !known.has(name));
};
