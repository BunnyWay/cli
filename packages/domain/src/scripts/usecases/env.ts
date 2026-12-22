/**
 * A script's variables and secrets: the project's .env (`scripts env pull`
 * and `push`, through the Workspace port), and one at a time (`list`, `set`
 * and `remove`, as `apps env` has them).
 */
import { CommandInputError, read, run, SecretId, VariableId } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type {
  ScriptsEnvPullInput,
  ScriptsEnvPushInput,
  ScriptsEnvRemoveInput,
  ScriptsEnvSetInput,
} from "../../generated/inputs.ts";
import { pullDotenv, readDotenvFile, requireSet } from "../../kernel/dotenv.ts";
import { stoppedAt } from "../../kernel/errors.ts";
import { idFrom, type ScriptId } from "../../kernel/ids.ts";
import { type EnvPull, type EnvPushed, looksSecret, type Script, type ScriptEnv } from "../model/script.ts";
import { readScript } from "./script.ts";

/**
 * Write the script's variables into the env file, as the released CLI's
 * `scripts env pull`: each set where the file has it, added where it
 * doesn't, every other line kept. Secrets can't be read back, so they're
 * named, not written. The file ends up readable by you only.
 */
export const pullEnv = (id: ScriptId, input: ScriptsEnvPullInput) =>
  Effect.gen(function* () {
    const script = yield* readScript(id);
    const values = script.variables.map(
      (variable) => [variable.name, Option.getOrElse(variable.value, () => "")] as const,
    );
    const { added, changed } = yield* pullDotenv(input.file, values);
    const pulled: EnvPull = {
      id,
      name: script.name,
      file: input.file,
      added,
      changed,
      secretsLeftOut: [...script.secrets],
    };

    return pulled;
  });

/** The name as the script holds it (exactly as typed first, then in any case), else upper-cased: the API's names are case-sensitive. */
const heldAs = (names: ReadonlyArray<string>, typed: string) => {
  const name = typed.toUpperCase();
  return names.find((each) => each === typed) ?? names.find((each) => each.toUpperCase() === name) ?? name;
};

const upper = (names: ReadonlyArray<string> | undefined) => new Set((names ?? []).map((name) => name.toUpperCase()));

/**
 * Set the script's variables and secrets from the env file, as the released
 * CLI's `scripts env push --all`: names upper-cased (one the script holds
 * in another case keeps it, or the API would add a second), each a secret when
 * `--secrets` says so or it looks like a credential (unless `--plain` says
 * otherwise). A name the script already holds as the other kind is
 * skipped, since the API can't turn a variable into a secret. A failure
 * part-way is `Incomplete`, saying what was set.
 */
export const pushEnv = (id: ScriptId, input: ScriptsEnvPushInput) =>
  Effect.gen(function* () {
    const entries = yield* readDotenvFile(input.file);
    const only = upper(input.only);
    const secrets = upper(input.secrets);
    const plain = upper(input.plain);
    const present = new Set(entries.map((entry) => entry.key.toUpperCase()));
    yield* requireSet(input.file, "--only", only, present);
    yield* requireSet(input.file, "--secrets", secrets, present);
    yield* requireSet(input.file, "--plain", plain, present);
    const both = [...secrets].filter((name) => plain.has(name));
    if (both.length > 0) {
      return yield* new CommandInputError({
        message: `${both.join(", ")}: name each in --secrets or --plain, not both`,
      });
    }
    const chosen = entries.filter((entry) => only.size === 0 || only.has(entry.key.toUpperCase()));
    if (chosen.length === 0) return yield* new CommandInputError({ message: `${input.file} sets no variables` });

    const script = yield* readScript(id);
    const variables = new Set(script.variables.map((variable) => variable.name.toUpperCase()));
    const held = new Set(script.secrets.map((name) => name.toUpperCase()));
    const pushed: Array<EnvPushed> = [];
    for (const entry of chosen) {
      const name = entry.key.toUpperCase();
      const secret = secrets.has(name) || (!plain.has(name) && looksSecret(name));
      if ((secret && variables.has(name)) || (!secret && held.has(name))) {
        pushed.push({
          name,
          secret,
          action: "skipped",
          reason: secret ? "it's a variable on the script" : "it's a secret on the script",
        });
        continue;
      }
      const names = secret ? script.secrets : script.variables.map((variable) => variable.name);
      const Name = heldAs(names, entry.key);
      const sent = secret
        ? run("scripts.secrets.set", { params: { id }, body: { Name, Secret: entry.value } })
        : run("scripts.variables.set", { params: { id }, body: { Name, DefaultValue: entry.value } });
      yield* sent.pipe(
        Effect.mapError(
          stoppedAt(
            `Setting ${Name}`,
            Object.fromEntries(
              pushed.filter((each) => each.action !== "skipped").map((each) => [each.name, each.action]),
            ),
          ),
        ),
      );
      pushed.push({ name: Name, secret, action: (secret ? held : variables).has(name) ? "updated" : "created" });
    }

    return { id, name: script.name, file: input.file, pushed };
  });

// One variable or secret at a time: `scripts env list`, `set` and `remove`, as `apps env` has them.

const envOf = (script: Script): ScriptEnv => ({
  id: script.id,
  name: script.name,
  variables: script.variables.map((variable) => ({
    name: variable.name,
    value: Option.getOrNull(variable.value),
  })),
  secrets: script.secrets,
});

export const listEnv = (id: ScriptId) => Effect.map(readScript(id), envOf);

/**
 * Set a variable, or a secret: the name upper-cased, as the released CLI's
 * `scripts env set`, unless the script holds it in another case, which is
 * then the one changed. A name the script holds as the other kind is refused,
 * since the API can't turn one into the other. The result is the script's
 * env with the change, not read back.
 */
export const setEnv = (id: ScriptId, input: ScriptsEnvSetInput) =>
  Effect.gen(function* () {
    const name = input.name.toUpperCase();
    const env = envOf(yield* readScript(id));
    const isVariable = env.variables.some((variable) => variable.name.toUpperCase() === name);
    const isSecret = env.secrets.some((secret) => secret.toUpperCase() === name);
    if (input.secret ? isVariable : isSecret) {
      return yield* new CommandInputError({
        message: `${env.name} has a ${input.secret ? "variable" : "secret"} named ${name}: remove it first (bunny scripts env remove ${name} --script ${id}) to set it as a ${input.secret ? "secret" : "variable"}`,
      });
    }
    const names = input.secret ? env.secrets : env.variables.map((variable) => variable.name);
    const Name = heldAs(names, input.name);
    if (input.secret) {
      yield* run("scripts.secrets.set", { params: { id }, body: { Name, Secret: input.value } });
      return { ...env, secrets: isSecret ? env.secrets : [...env.secrets, Name] } satisfies ScriptEnv;
    }
    yield* run("scripts.variables.set", { params: { id }, body: { Name, DefaultValue: input.value } });
    const variables = isVariable
      ? env.variables.map((variable) => (variable.name === Name ? { name: Name, value: input.value } : variable))
      : [...env.variables, { name: Name, value: input.value }];
    return { ...env, variables } satisfies ScriptEnv;
  });

/** Remove a variable or a secret by name, whichever the script holds it as. */
export const removeEnv = (id: ScriptId, input: ScriptsEnvRemoveInput) =>
  Effect.gen(function* () {
    const name = input.name.toUpperCase();
    const env = envOf(yield* readScript(id));
    const same = (other: string | null | undefined) => other?.toUpperCase() === name;
    if (env.variables.some((variable) => same(variable.name))) {
      const script = yield* read("scripts.get", { params: { id } });
      const found = (script.EdgeScriptVariables ?? []).find((variable) => same(variable.Name));
      const variableId = Option.getOrUndefined(idFrom(VariableId, found?.Id));
      if (variableId !== undefined) yield* run("scripts.variables.delete", { params: { id, variableId } });
      return { ...env, variables: env.variables.filter((variable) => !same(variable.name)) } satisfies ScriptEnv;
    }
    if (env.secrets.some(same)) {
      const listed = yield* read("scripts.secrets.list", { params: { id } });
      const found = (listed.Secrets ?? []).find((secret) => same(secret.Name));
      const secretId = Option.getOrUndefined(idFrom(SecretId, found?.Id));
      if (secretId !== undefined) yield* run("scripts.secrets.delete", { params: { id, secretId } });
      return { ...env, secrets: env.secrets.filter((secret) => !same(secret)) } satisfies ScriptEnv;
    }
    return yield* new CommandInputError({ message: `${env.name} has no variable or secret ${name}` });
  });
