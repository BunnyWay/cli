/**
 * From the registry's answers to what people see. The quirk named here,
 * once: every repository is stored under the account's id
 * (`<account id>/<name>`), which people never type or see.
 */
import { RegistryRepositories, RegistryTags } from "./model.ts";

/** A stored repository as people name it: without the account's id. */
export const shortName = (stored: string, namespace: string) =>
  stored.startsWith(`${namespace}/`) ? stored.slice(namespace.length + 1) : stored;

/** The account's repositories, by short name, in order. Others the catalog lists aren't the account's. */
export const repositoriesFrom = (stored: ReadonlyArray<string>, namespace: string) =>
  RegistryRepositories.make(
    stored
      .filter((name) => name.startsWith(`${namespace}/`))
      .map((name) => shortName(name, namespace))
      .sort(),
  );

export const tagsFrom = (stored: string, namespace: string, tags: ReadonlyArray<string>) =>
  RegistryTags.make({ repository: shortName(stored, namespace), tags: [...tags].sort() });
