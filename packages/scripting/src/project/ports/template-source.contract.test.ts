import { posix } from "node:path";
import { MemoryFiles, runContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { memoryTemplateSource } from "../../testing/memory/project.ts";
import { customTemplate, defaultTemplate } from "../domain/template.ts";
import {
  TEMPLATE_FILE,
  type TemplateSourceSubject,
  templateSourceContract,
} from "./template-source.contract.ts";

const TEMPLATE = defaultTemplate("standalone");

// The adapter over git runs this contract in the CLI, on a real `git` and the CLI's own process runner:
// `packages/cli/src/commands/scripts/template-source.contract.test.ts`. A scripted runner here would test the script.
runContract(templateSourceContract, {
  "in memory": Effect.sync((): TemplateSourceSubject => {
    const files = new MemoryFiles("/work");
    files.write("/work/taken/keep", "kept");
    files.link("/work/dangling", "/work/nowhere");
    return {
      source: memoryTemplateSource(files, {
        [TEMPLATE.repository]: { [TEMPLATE_FILE.path]: TEMPLATE_FILE.text },
      }),
      template: TEMPLATE,
      unfetchable: customTemplate("https://example.invalid/none", "standalone"),
      free: "/work/free",
      taken: "/work/taken",
      dangling: "/work/dangling",
      join: posix.join,
      read: (path) =>
        Effect.sync(() =>
          Option.map(
            Option.fromNullable(files.read(path)),
            (file) => file.content,
          ),
        ),
      exists: (path) => Effect.sync(() => files.exists(path)),
    };
  }),
});
