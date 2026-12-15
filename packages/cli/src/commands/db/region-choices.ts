import type { components } from "@bunny.net/openapi-client/generated/database.d.ts";
import type { PromptChoice } from "@/core/effect/prompt.ts";

type PossibleRegion = components["schemas"]["PossibleRegion"];
type Region = components["schemas"]["Region"];

export const GROUP_LABELS: Record<string, string> = {
  EU: "Europe",
  NA: "North America",
  SA: "South America",
  AF: "Africa",
  ASIA: "Asia",
  OC: "Oceania",
};

export const GROUP_ORDER = ["EU", "NA", "SA", "AF", "ASIA", "OC"];

/** Prompt choices ordered by continent, each labelled with its continent; `selected` ones start ticked. */
export function groupedRegionChoices(
  regions: Region[],
  selected?: Set<string>,
): PromptChoice<PossibleRegion>[] {
  const byGroup = new Map<string, Region[]>();
  for (const r of regions) {
    const group = r.group ?? "Other";
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group)?.push(r);
  }

  const choices: PromptChoice<PossibleRegion>[] = [];
  for (const group of GROUP_ORDER) {
    for (const r of byGroup.get(group) ?? []) {
      choices.push({
        title: `${r.name} (${r.id})`,
        value: r.id,
        description: GROUP_LABELS[group] ?? group,
        ...(selected?.has(r.id) ? { selected: true } : {}),
      });
    }
  }
  return choices;
}
