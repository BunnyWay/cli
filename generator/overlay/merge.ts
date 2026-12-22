/**
 * How `index.ts` merges the product overlays, and the checks it makes:
 * no key, entry or business object path claimed by two products, and an
 * `outputOrder` naming only products there are; then each business
 * object's defaults filled in (`resolveObject`). Pure, so it's tested with
 * made-up products in `merge.test.ts`. Owned by the CLI team.
 */
import { kebab } from "../naming.ts";
import type { ActionOverlay, ObjectOverlay, ProductOverlay, ResolvedObject } from "./types.ts";

export type Product = readonly [file: string, overlay: ProductOverlay];
export type Part = keyof ProductOverlay;
export type OutputOrder = Partial<Record<Part, ReadonlyArray<string>>>;

/** Each file `outputOrder` pins is one of the products. */
export function checkOutputOrder(products: ReadonlyArray<Product>, outputOrder: OutputOrder): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const [part, files] of Object.entries(outputOrder)) {
    for (const file of files ?? []) {
      if (!products.some(([name]) => name === file)) {
        problems.push(`overlay: outputOrder.${part} names ${file}, which is not in products`);
      }
    }
  }
  return problems;
}

/** The merges over these products, each failing on the first thing two products both claim. */
export function merger(products: ReadonlyArray<Product>, outputOrder: OutputOrder) {
  /** The products in the order `part` is merged in. */
  const inOrder = (part: Part): ReadonlyArray<Product> => {
    const pinned = outputOrder[part] ?? [];
    const first = pinned.flatMap((file) => products.filter(([name]) => name === file));
    return [...first, ...products.filter(([name]) => !pinned.includes(name))];
  };

  /** Merges one record part, failing on a key two products both define. */
  const record = <A>(part: Part, pick: (overlay: ProductOverlay) => Readonly<Record<string, A>> | undefined) => {
    const merged: Record<string, A> = {};
    const owner = new Map<string, string>();
    for (const [file, overlay] of inOrder(part)) {
      for (const [key, value] of Object.entries(pick(overlay) ?? {})) {
        const other = owner.get(key);
        if (other) throw new Error(`overlay: ${part} "${key}" is defined in both ${other} and ${file}`);
        owner.set(key, file);
        merged[key] = value;
      }
    }
    return merged;
  };

  /** Merges one list part, failing on an entry two products both list. */
  const list = (part: Part, pick: (overlay: ProductOverlay) => ReadonlyArray<string> | undefined) => {
    const merged: Array<string> = [];
    const owner = new Map<string, string>();
    for (const [file, overlay] of inOrder(part)) {
      for (const entry of pick(overlay) ?? []) {
        const other = owner.get(entry);
        if (other && other !== file)
          throw new Error(`overlay: ${part} "${entry}" is listed in both ${other} and ${file}`);
        owner.set(entry, file);
        merged.push(entry);
      }
    }
    return merged;
  };

  /** Merges business objects, failing on two at the same command path. */
  const objects = () => {
    const merged: Array<ObjectOverlay> = [];
    const owner = new Map<string, string>();
    for (const [file, overlay] of inOrder("objects")) {
      for (const object of overlay.objects ?? []) {
        const path = object.path.join(" ");
        const other = owner.get(path);
        if (other) throw new Error(`overlay: objects "${path}" is declared in both ${other} and ${file}`);
        owner.set(path, file);
        merged.push(object);
      }
    }
    return merged;
  };

  return { record, list, objects };
}

/**
 * An object with the overlay's defaults filled in: each field's flag (its
 * key in kebab case) and each action's fields (none). Keys keep the order
 * the IR has always had them in: `flag` after `key`, `fields` after
 * `readOnly` and `destructive`.
 */
export function resolveObject(object: ObjectOverlay): ResolvedObject {
  const resolveAction = ({ name, summary, target, readOnly, destructive, fields, ...rest }: ActionOverlay) => ({
    name,
    summary,
    target,
    readOnly,
    ...(destructive === undefined ? {} : { destructive }),
    fields: (fields ?? []).map(({ key, flag, ...field }) => ({ key, flag: flag ?? kebab(key), ...field })),
    ...rest,
  });
  return { ...object, actions: object.actions.map(resolveAction) };
}
