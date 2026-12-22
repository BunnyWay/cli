import { expect, test } from "vitest";
import { parse } from "yaml";
import { findPreset } from "./presets.ts";
import { renderSitesWorkflow } from "./workflow.ts";

test("pushes to main deploy unless the repository's branch differs", () => {
  const preset = findPreset("static")!;
  expect(
    renderSitesWorkflow({ site: "s", preset, packageManager: "npm" }),
  ).toContain("    branches: [main]");
  expect(
    renderSitesWorkflow({
      site: "s",
      preset,
      packageManager: "npm",
      branch: "master",
    }),
  ).toContain('    branches: ["master"]');
});

test("a branch with YAML flow syntax stays one branch", () => {
  const yml = renderSitesWorkflow({
    site: "s",
    preset: findPreset("static")!,
    packageManager: "npm",
    branch: "release,prod]",
  });
  const workflow = parse(yml) as {
    on?: { push?: { branches: string[] } };
  };
  expect(workflow.on?.push?.branches).toEqual(["release,prod]"]);
});
