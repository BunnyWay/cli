/**
 * What a service remembers of the objects it has handed out, so that an
 * operation that takes one back acts on what the service knows of it and
 * never on what the object says of itself.
 */
export interface HandedOut<Handed extends object, Known> {
  /** Remember `known` for `handed`, and answer `handed`. */
  readonly remember: (handed: Handed, known: Known) => Handed;
  /**
   * What was remembered for `handed`. Throws for an object this registry
   * did not hand out (a copy, a literal, another service's): giving one
   * back is a defect of the caller, never a failure to recover from.
   */
  readonly known: (handed: Handed) => Known;
}

/**
 * A registry of handed-out objects. It keeps what it was told and never
 * reads a field of the object, so a field changed after the object was
 * handed out changes nothing of what is known. It holds the objects
 * weakly: one nobody keeps is forgotten.
 */
export const handedOut = <Handed extends object, Known>(): HandedOut<
  Handed,
  Known
> => {
  const remembered = new WeakMap<Handed, { readonly known: Known }>();
  return {
    remember: (handed, known) => {
      remembered.set(handed, { known });
      return handed;
    },
    known: (handed) => {
      const found = remembered.get(handed);
      if (found === undefined) {
        throw new Error(
          "An object this service did not hand out was given back to it.",
        );
      }
      return found.known;
    },
  };
};
