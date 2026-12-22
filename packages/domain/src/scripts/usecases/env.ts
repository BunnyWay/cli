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

const sameName = (typed: string) => (name: string) => name.toUpperCase() === typed.toUpperCase();

/** The name the script holds for what was typed: exactly that, else the one that differs only by case. Several is a refusal. */
const heldAs = (script: string, names: ReadonlyArray<string>, typed: string) => {
  const found = names.includes(typed) ? [typed] : names.filter(sameName(typed));
  return found.length > 1
    ? Effect.fail(
        new CommandInputError({ message: `${script} has ${found.join(" and ")}: write the one you mean exactly` }),
      )
    : Effect.succeed(found[0]);
};

const upper = (names: ReadonlyArray<string> | undefined) => new Set((names ?? []).map((name) => name.toUpperCase()));

/**
 * Set the script's variables and secrets from the env file, as the released
 * CLI's `scripts env push --all`: names upper-cased (one the script holds
 * in another case keeps it, or the API would add a second), each a secret when
 * `--secrets` says so or it looks like a credential (unless `--plain` says
 * otherwise). A name the script holds only as the other kind is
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
    const variables = script.variables.map((variable) => variable.name);
    // Every name is settled before the first write, so an unclear one changes nothing.
    const planned = yield* Effect.forEach(chosen, (entry) =>
      Effect.gen(function* () {
        const name = entry.key.toUpperCase();
        const secret = secrets.has(name) || (!plain.has(name) && looksSecret(name));
        const [own, other] = secret ? [script.secrets, variables] : [variables, script.secrets];
        const held = yield* heldAs(script.name, own, entry.key);
        const skipped = held === undefined && other.some(sameName(name));
        return { name: held ?? name, value: entry.value, secret, held: held !== undefined, skipped };
      }),
    );
    const pushed: Array<EnvPushed> = [];
    for (const { name, value, secret, held, skipped } of planned) {
      if (skipped) {
        pushed.push({
          name,
          secret,
          action: "skipped",
          reason: secret ? "it's a variable on the script" : "it's a secret on the script",
        });
        continue;
      }
      const sent = secret
        ? run("scripts.secrets.set", { params: { id }, body: { Name: name, Secret: value } })
        : run("scripts.variables.set", { params: { id }, body: { Name: name, DefaultValue: value } });
      yield* sent.pipe(
        Effect.mapError(
          stoppedAt(
            `Setting ${name}`,
            Object.fromEntries(
              pushed.filter((each) => each.action !== "skipped").map((each) => [each.name, each.action]),
            ),
          ),
        ),
      );
      pushed.push({ name, secret, action: held ? "updated" : "created" });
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
 * then the one changed. A name the script holds only as the other kind is refused,
 * since the API can't turn one into the other. The result is the script's
 * env with the change, not read back.
 */
export const setEnv = (id: ScriptId, input: ScriptsEnvSetInput) =>
  Effect.gen(function* () {
    const env = envOf(yield* readScript(id));
    const variableNames = env.variables.map((variable) => variable.name);
    const [own, other] = input.secret ? [env.secrets, variableNames] : [variableNames, env.secrets];
    const held = yield* heldAs(env.name, own, input.name);
    const name = held ?? input.name.toUpperCase();
    if (held === undefined && other.some(sameName(name))) {
      return yield* new CommandInputError({
        message: `${env.name} has a ${input.secret ? "variable" : "secret"} named ${name}: remove it first (bunny scripts env remove ${name} --script ${id}) to set it as a ${input.secret ? "secret" : "variable"}`,
      });
    }
    if (input.secret) {
      yield* run("scripts.secrets.set", { params: { id }, body: { Name: name, Secret: input.value } });
      return { ...env, secrets: held === undefined ? [...env.secrets, name] : env.secrets } satisfies ScriptEnv;
    }
    yield* run("scripts.variables.set", { params: { id }, body: { Name: name, DefaultValue: input.value } });
    const variables =
      held === undefined
        ? [...env.variables, { name, value: input.value }]
        : env.variables.map((variable) => (variable.name === name ? { name, value: input.value } : variable));
    return { ...env, variables } satisfies ScriptEnv;
  });

/**
 * Remove a variable or a secret by name, whichever the script holds. Held
 * as both, it's the variable that goes, or with `--secret` the secret.
 */
export const removeEnv = (id: ScriptId, input: ScriptsEnvRemoveInput) =>
  Effect.gen(function* () {
    const env = envOf(yield* readScript(id));
    const names = env.variables.map((variable) => variable.name);
    // Typed exactly as only a secret is named, a variable in another case isn't the one meant.
    const onlySecret = input.secret || (!names.includes(input.name) && env.secrets.includes(input.name));
    const variable = onlySecret ? undefined : yield* heldAs(env.name, names, input.name);
    if (variable !== undefined) {
      const script = yield* read("scripts.get", { params: { id } });
      const found = (script.EdgeScriptVariables ?? []).find((each) => each.Name === variable);
      const variableId = Option.getOrUndefined(idFrom(VariableId, found?.Id));
      if (variableId !== undefined) yield* run("scripts.variables.delete", { params: { id, variableId } });
      return { ...env, variables: env.variables.filter((each) => each.name !== variable) } satisfies ScriptEnv;
    }
    const secret = yield* heldAs(env.name, env.secrets, input.name);
    if (secret !== undefined) {
      const listed = yield* read("scripts.secrets.list", { params: { id } });
      const found = (listed.Secrets ?? []).find((each) => each.Name === secret);
      const secretId = Option.getOrUndefined(idFrom(SecretId, found?.Id));
      if (secretId !== undefined) yield* run("scripts.secrets.delete", { params: { id, secretId } });
      return { ...env, secrets: env.secrets.filter((each) => each !== secret) } satisfies ScriptEnv;
    }
    return yield* new CommandInputError({
      message: `${env.name} has no ${input.secret ? "" : "variable or "}secret ${input.name.toUpperCase()}`,
    });
  });
