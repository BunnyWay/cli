/**
 * `bunny skills install|remove`, end to end in a temporary project with
 * HOME pointing at a temporary folder: the skill is generated from the
 * commands this CLI has, never sent anywhere.
 */
import { mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discovery } from "@bunny.net/domain";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runCli } from "./testing/harness.ts";

let cwd: string;
let home: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-skills-"));
  home = await mkdtemp(join(tmpdir(), "bunny-home-"));
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(previous);
});

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

describe("bunny skills", () => {
  test("install writes AGENTS.md's block and the skill, one reference per group, from the CLI's own commands", async () => {
    await writeFile(join(cwd, "AGENTS.md"), "# Mine\n\nKeep this.\n");
    const result = await runCli(["skills", "install"], { env: { HOME: home } });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(result.requests).toEqual([]);
    const agents = await readFile(join(cwd, "AGENTS.md"), "utf8");
    expect(agents.startsWith("# Mine\n\nKeep this.\n\n<!-- bunny-cli:start -->")).toBe(true);
    expect(agents.trimEnd().endsWith("<!-- bunny-cli:end -->")).toBe(true);

    const root = join(cwd, ".agents/skills/bunny-cli");
    const skill = await readFile(join(root, "SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\nname: bunny-cli\ndescription: /);
    const groups = [...new Set(discovery.entries.map((entry) => entry.group))].sort();
    expect((await readdir(join(root, "references"))).sort()).toEqual(groups.map((group) => `${group}.md`));
    for (const group of groups) expect(skill).toContain(`(references/${group}.md)`);
    const sites = await readFile(join(root, "references/sites.md"), "utf8");
    expect(sites).toContain(
      "- `bunny sites domains add <hostname> --site`: Add a custom domain to a site, wait for its DNS, then get it a free certificate _(changes things)_",
    );
    expect(sites).toContain("- `bunny sites deploy <dir> --site`:");
    expect(sites).toMatch(/`bunny sites delete \[id\]`: .* _\(changes things, destructive\)_/);
    // No Claude Code here, so no .claude/skills.
    expect(await exists(join(cwd, ".claude"))).toBe(false);
    expect(JSON.parse(result.stdout).files[0]).toBe("AGENTS.md");
  });

  test("installing again refreshes the block in place; Claude Code's directory too when the project has one", async () => {
    await mkdir(join(cwd, ".claude"));
    await runCli(["skills", "install"], { env: { HOME: home } });
    await writeFile(join(cwd, "AGENTS.md"), `${await readFile(join(cwd, "AGENTS.md"), "utf8")}\n## After\n`);
    const again = await runCli(["skills", "install"], { env: { HOME: home } });
    expect(again.exit, again.stdout).toBe(0);
    const agents = await readFile(join(cwd, "AGENTS.md"), "utf8");
    expect(agents.match(/bunny-cli:start/g)).toHaveLength(1);
    expect(agents).toContain("## After");
    expect(await exists(join(cwd, ".claude/skills/bunny-cli/SKILL.md"))).toBe(true);
  });

  test("remove takes out what install wrote, asks first, and leaves the rest of AGENTS.md", async () => {
    await writeFile(join(cwd, "AGENTS.md"), "# Mine\n");
    await runCli(["skills", "install"], { env: { HOME: home } });
    const unforced = await runCli(["skills", "remove"], { env: { HOME: home } });
    expect(unforced.exit).toBe(1);
    expect(await exists(join(cwd, ".agents/skills/bunny-cli"))).toBe(true);
    const removed = await runCli(["skills", "remove", "--force"], { env: { HOME: home } });
    expect(removed.exit, removed.stdout).toBe(0);
    expect(JSON.parse(removed.stdout).removed).toEqual(["AGENTS.md", ".agents/skills/bunny-cli"]);
    expect(await readFile(join(cwd, "AGENTS.md"), "utf8")).toBe("# Mine\n");
    expect(await exists(join(cwd, ".agents/skills/bunny-cli"))).toBe(false);
  });

  test("an AGENTS.md install made alone is removed whole", async () => {
    await runCli(["skills", "install"], { env: { HOME: home } });
    await runCli(["skills", "remove", "--force"], { env: { HOME: home } });
    expect(await exists(join(cwd, "AGENTS.md"))).toBe(false);
  });

  test("--global writes to the home directory's skills, for every project; not into the home directory as a project", async () => {
    const global = await runCli(["skills", "install", "--global"], { env: { HOME: home } });
    expect(global.exit, global.stdout).toBe(0);
    expect(await exists(join(home, ".agents/skills/bunny-cli/SKILL.md"))).toBe(true);
    expect(await exists(join(home, ".claude/skills/bunny-cli/SKILL.md"))).toBe(true);
    expect(await exists(join(cwd, "AGENTS.md"))).toBe(false);

    process.chdir(home);
    const here = await runCli(["skills", "install"], { env: { HOME: home } });
    expect(JSON.parse(here.stdout).error).toContain("Your home directory isn't a project");
    // A project remove in the home directory leaves the global install alone.
    await runCli(["skills", "remove", "--force"], { env: { HOME: home } });
    expect(await exists(join(home, ".agents/skills/bunny-cli/SKILL.md"))).toBe(true);
    await runCli(["skills", "remove", "--global", "--force"], { env: { HOME: home } });
    expect(await exists(join(home, ".agents/skills/bunny-cli"))).toBe(false);
  });

  test("refuses broken markers and a symlink out of the project", async () => {
    await writeFile(join(cwd, "AGENTS.md"), "<!-- bunny-cli:end -->\n<!-- bunny-cli:start -->\n");
    const broken = await runCli(["skills", "install"], { env: { HOME: home } });
    expect(JSON.parse(broken.stdout).error).toContain("AGENTS.md has a broken bunny-cli block");
    await writeFile(join(cwd, "AGENTS.md"), "");
    const elsewhere = await mkdtemp(join(tmpdir(), "bunny-elsewhere-"));
    await symlink(elsewhere, join(cwd, ".agents"));
    const escaped = await runCli(["skills", "install"], { env: { HOME: home } });
    expect(JSON.parse(escaped.stdout).error).toContain("a symlink takes it outside");
    expect(await readdir(elsewhere)).toEqual([]);
  });
});
