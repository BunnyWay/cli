import chalk from "chalk";
import { Effect } from "effect";
import { bunny } from "@/core/colors.ts";
import { Output } from "@/core/effect/output.ts";
import { VERSION } from "@/core/version.ts";
import { type Family, familyName } from "./families.ts";

/** What `bunny` alone prints: the mark, the families and the global flags. */
export const landing = (families: ReadonlyArray<Family>, columns: number) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const art = `
              @@@@
             @@@@
             @@@@
           @@@@@@  @@@@@@@     @@@@      @@@@@  @@@@ @@@@@@@@    @@@@ @@@@@@@@  @@@@@      @@@@
        @@@@@@@@@@@@@@@@@@@@   @@@@      @@@@   @@@@@@@@@@@@@@   @@@@@@@@@@@@@@ @@@@@     @@@@@
                       @@@@@  @@@@@      @@@@   @@@@@    @@@@@   @@@@@    @@@@@  @@@@    @@@@@
@@@@ @@@@@@@@@@@        @@@@@ @@@@       @@@@  @@@@@      @@@@  @@@@@      @@@@  @@@@@  @@@@@                        ${bunny("@@")}
           @@@@@        @@@@  @@@@      @@@@@  @@@@      @@@@@  @@@@       @@@@   @@@@ @@@@@      ${bunny("@@ @@@     @@@@  @@@@@@")}
           @@@@@       @@@@@  @@@@      @@@@   @@@@      @@@@@  @@@@      @@@@@   @@@@@@@@@      ${bunny("@@@@  @@  @@   @@  @@")}
           @@@@@      @@@@@  @@@@@     @@@@@   @@@@      @@@@   @@@@      @@@@    @@@@@@@@       ${bunny("@@    @@ @@@@@@@   @@")}
           @@@@@@@@@@@@@@@    @@@@@@@@@@@@@@  @@@@@      @@@@  @@@@@      @@@@     @@@@@@        ${bunny("@@    @@ @@        @@")}
          @@@@ @@@@@@@@@       @@@@@@@@  @@@  @@@@      @@@@@  @@@@      @@@@@     @@@@@     @@  ${bunny("@@    @@  @@@@@    +@@@")}
                                                                                  @@@@@
                                                                                 @@@@@
                                                                                @@@@@
  `;
    if (columns >= 135) yield* output.log(art);
    yield* output.dim(`  ${chalk.bold("bunny")} ${chalk.gray(`v${VERSION}`)}`);
    yield* output.dim("  The official bunny.net CLI.\n");

    yield* output.log(bunny.bold("  Commands:\n"));
    for (const family of families) {
      if (family.hidden || family.offLanding) continue;
      yield* output.dim(
        `    ${chalk.reset.bold(familyName(family).padEnd(12))}${family.describe}`,
      );
    }

    yield* output.log();
    yield* output.log(bunny.bold("  Global Options:\n"));
    yield* output.dim(
      `    ${chalk.reset.bold("-p, --profile".padEnd(22))}Configuration profile to use ${chalk.gray('(default: "default")')}`,
    );
    yield* output.dim(
      `    ${chalk.reset.bold("-o, --output".padEnd(22))}Output format: text, json, table, csv, markdown ${chalk.gray('(default: "text")')}`,
    );
    yield* output.dim(
      `    ${chalk.reset.bold("--api-key".padEnd(22))}API key (takes priority over profile and environment)`,
    );
    yield* output.dim(
      `    ${chalk.reset.bold("-v, --verbose".padEnd(22))}Enable verbose output`,
    );

    yield* output.log();
    const examples = [
      ["Create a database", "bunny db create"],
      ["Create an edge script", "bunny scripts init"],
      ["Add a domain to manage DNS", "bunny dns zones create example.com"],
      ["Create a dev sandbox", "bunny sandbox create my-sandbox"],
      ["Deploy a static site", "bunny sites deploy"],
      ["Upload a video to Stream", "bunny stream videos upload ./video.mp4"],
      ["Deploy an app", "bunny apps deploy"],
    ];

    yield* output.log(bunny.bold("  Examples:\n"));
    for (const [desc, cmd] of examples) {
      yield* output.dim(`  ${chalk.gray("–")} ${desc}\n`);
      yield* output.log(`    ${bunny(`$ ${cmd}`)}\n`);
    }

    yield* output.log();
    yield* output.dim("  Run `bunny <command> --help` for more information.");
    yield* output.dim("  Run `bunny login` to get started.\n");
  });
