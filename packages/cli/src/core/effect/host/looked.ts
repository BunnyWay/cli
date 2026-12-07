/** The system's code for a refusal (`EACCES`, `EISDIR`), never its message, which holds an absolute path. */
export const codeOf = (cause: unknown): string =>
  typeof cause === "object" &&
  cause !== null &&
  "code" in cause &&
  typeof cause.code === "string"
    ? cause.code
    : "UNKNOWN";

/** What the system says of a path, or the code it refused with. */
export type Looked<Facts> =
  | { readonly facts: Facts }
  | { readonly code: string };

/** Ask the system about a path, and keep its refusal as a value. */
export const look = <Facts>(read: () => Facts): Looked<Facts> => {
  try {
    return { facts: read() };
  } catch (cause) {
    return { code: codeOf(cause) };
  }
};
