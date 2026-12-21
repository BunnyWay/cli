/**
 * `bunny open [target] [id]` and `bunny docs [topic]`: the dashboard and the
 * documentation, for the project's linked objects or the one named.
 *
 * Where each product lives is data in the overlay, carried by the IR: a
 * group's documentation and dashboard listing (`GroupMeta.docs`,
 * `.dashboard`), and an id brand's page for one (`IdBrand.dashboard`). A
 * bunny.jsonc section reaches them through its objects' id brand, so
 * `bunny open sites` finds a site's storage zone page.
 *
 * The URL opens through the `Browser` port. It's printed instead with
 * `--print`, with JSON output (a script or an agent wants the URL, not a
 * window), or where a browser wouldn't reach the person (SSH, CI, no display).
 */
import { Catalogue, CommandInputError } from "@bunny.net/catalogue";
import { Browser, type BrowserFailed } from "@bunny.net/domain";
import { ir } from "@bunny.net/ir/data";
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { withLocalEffects } from "./api.ts";
import { BrowserReach, dashboardUrl } from "./login.ts";
import { linkedEntries } from "./names.ts";
import { handled, outputMode, printResult, say } from "./output.ts";

export const DOCS_URL = "https://bunny.net/docs";

/** A name `bunny open` and `bunny docs` take: a command group, or a bunny.jsonc section. */
export interface Place {
  readonly name: string;
  readonly docs?: string;
  /** The dashboard's listing: `/scripts`. */
  readonly list?: string;
  /** The dashboard's page for one: `/scripts/{id}`. */
  readonly one?: string;
  /** bunny.jsonc sections whose entries it opens. */
  readonly sections: ReadonlyArray<string>;
}

const brandPages = new Map(
  (Catalogue.ids ?? []).flatMap((brand) => (brand.dashboard ? [[brand.name, brand.dashboard]] : [])),
);

/** The sections that link objects of a brand: a storage zone's are `storage` and `sites`. */
const sectionsOf = (brand: string | undefined) => [
  ...new Set(ir.objects.flatMap((object) => (object.section && object.id.schema === brand ? [object.section] : []))),
];

/** The one id brand with a dashboard page among a group's commands, if there's exactly one. */
const brandOfGroup = (group: string) => {
  const brands = new Set(
    Catalogue.commands
      .filter((command) => command.path[0] === group)
      .flatMap((command) => command.params.flatMap((param) => (param.brand ? [param.brand] : [])))
      .filter((brand) => brandPages.has(brand)),
  );
  return brands.size === 1 ? [...brands][0] : undefined;
};

/** Id brands whose page belongs to a group with docs or a listing of its own (`PullZoneId` to `pullzones`). */
const ownedBrands = new Set(
  Catalogue.groups.flatMap((group) => {
    const brand = group.docs || group.dashboard ? brandOfGroup(group.name) : undefined;
    return brand ? [brand] : [];
  }),
);

const groupPlaces: ReadonlyArray<Place & { readonly brand?: string }> = Catalogue.groups.flatMap((group) => {
  const brand = brandOfGroup(group.name);
  // A page for one is enough to open (`bunny open apps <app>`), unless another group owns that
  // page: `statistics` takes pull zone ids, but `bunny open statistics 5` shouldn't open a pull zone.
  if (!group.docs && !group.dashboard && (!brand || ownedBrands.has(brand))) return [];
  return [
    {
      name: group.name,
      ...(group.docs ? { docs: group.docs } : {}),
      ...(group.dashboard ? { list: group.dashboard } : {}),
      ...(brand ? { brand, one: brandPages.get(brand) as string } : {}),
      sections: sectionsOf(brand),
    },
  ];
});

/** Every name, groups first, then each bunny.jsonc section a group's brand reaches (`databases`, `sites`). */
export const places: ReadonlyArray<Place> = [
  ...groupPlaces,
  ...[...new Set(ir.objects.flatMap((object) => (object.section ? [object.section] : [])))].flatMap((section) => {
    if (groupPlaces.some((place) => place.name === section)) return [];
    const brand = ir.objects.find((object) => object.section === section)?.id.schema;
    const group = groupPlaces.find((place) => place.brand === brand);
    return group ? [{ ...group, name: section, sections: [section] }] : [];
  }),
].map(({ brand: _, ...place }: Place & { readonly brand?: string }) => place);

const named = (name: string, wanted: "docs" | "dashboard") =>
  Effect.suspend(() => {
    const offered = places.filter((place) => (wanted === "docs" ? place.docs : place.list || place.one));
    const place = offered.find((each) => each.name === name.toLowerCase());
    return place
      ? Effect.succeed(place)
      : Effect.fail(
          new CommandInputError({
            message: `"${name}" isn't something with ${wanted === "docs" ? "documentation" : "a dashboard page"} here. Try: ${offered.map((each) => each.name).join(", ")}`,
          }),
        );
  });

/** What the project links, in the sections given (every one by default): `{ section, key, id }`. */
const linksIn = (sections: ReadonlyArray<string>) =>
  Effect.map(
    Effect.forEach(sections, (section) =>
      Effect.map(linkedEntries(section), (links) => links.map((link) => ({ section, key: link.key, id: link.id }))),
    ),
    (all) => all.flat(),
  );

const allSections = [...new Set(places.flatMap((place) => place.sections))];

const pageFor = (base: string, place: Place, id: string | number) =>
  `${base}${(place.one as string).replace("{id}", encodeURIComponent(String(id)))}`;

const placeOfSection = (section: string) =>
  places.find((place) => place.name === section) ?? places.find((place) => place.sections.includes(section));

/**
 * The dashboard URL: a given id (or a bunny.jsonc entry's name), else the
 * one object the project links there, else the listing. With no target, the
 * one object the project links at all, else the dashboard's home.
 */
export const dashboardFor = (target: string | undefined, id: string | undefined) =>
  Effect.gen(function* () {
    const base = yield* dashboardUrl;
    if (target === undefined) {
      const links = (yield* linksIn(allSections)).filter((link) => placeOfSection(link.section)?.one);
      const only = links.length === 1 ? links[0] : undefined;
      if (only) return pageFor(base, placeOfSection(only.section) as Place, only.id);
      if (links.length > 1) {
        yield* say(
          `bunny.jsonc links ${links.length}: name one, like \`bunny open ${links[0]?.section} ${links[0]?.key}\``,
        );
      }
      return base;
    }
    const place = yield* named(target, "dashboard");
    const links = yield* linksIn(place.sections);
    if (id !== undefined) {
      if (!place.one) {
        return yield* new CommandInputError({
          message: `${place.name} has no dashboard page for one: leave the id out`,
        });
      }
      const linked = links.find((link) => link.key === id);
      return pageFor(base, place, linked ? linked.id : id);
    }
    const only = links.length === 1 ? links[0] : undefined;
    if (only && place.one) return pageFor(base, place, only.id);
    return `${base}${place.list ?? ""}`;
  });

/** The documentation URL: the topic's, else the one product the project links, else the docs' home. */
export const docsFor = (topic: string | undefined) =>
  Effect.gen(function* () {
    if (topic !== undefined) return (yield* named(topic, "docs")).docs as string;
    const linked = new Set(
      (yield* linksIn(allSections)).flatMap((link) => {
        const docs = placeOfSection(link.section)?.docs;
        return docs ? [docs] : [];
      }),
    );
    return linked.size === 1 ? ([...linked][0] as string) : DOCS_URL;
  });

/** Open it, or print it where opening isn't what's wanted or wouldn't reach anyone. */
const openOrPrint = (url: string, print: boolean) =>
  Effect.gen(function* () {
    const json = (yield* outputMode) === "json";
    const headless = print || json ? undefined : yield* yield* BrowserReach;
    if (print || json || headless) {
      if (headless) yield* say(headless);
      return yield* json ? printResult({ url }) : Console.log(url);
    }
    yield* say(`Opening ${url}`);
    yield* withLocalEffects(Browser.use((browser) => browser.open(url))).pipe(
      Effect.catchTag("BrowserFailed", (error: BrowserFailed) =>
        Effect.andThen(say(`${error.message}. ${error.hint}`), Console.log(url)),
      ),
    );
  });

const printFlag = Flag.Boolean("print").pipe(
  Flag.withDescription("Print the URL instead of opening it"),
  Flag.withDefault(false),
);

const names = (wanted: "docs" | "dashboard") =>
  places
    .filter((place) => (wanted === "docs" ? place.docs : place.list || place.one))
    .map((place) => place.name)
    .join(", ");

export const openCommand = Command.make(
  "open",
  {
    target: Argument.String("target").pipe(
      Argument.withDescription(`What to open: ${names("dashboard")}. Default: what bunny.jsonc links`),
      Argument.optional,
    ),
    id: Argument.String("id").pipe(
      Argument.withDescription("Its id, or the name of its entry in bunny.jsonc. Default: the one linked"),
      Argument.optional,
    ),
    print: printFlag,
  },
  ({ target, id, print }) =>
    Effect.gen(function* () {
      const url = yield* dashboardFor(Option.getOrUndefined(target), Option.getOrUndefined(id));
      yield* openOrPrint(url, print);
    }).pipe(handled),
).pipe(
  Command.withDescription(
    "Open the bunny.net dashboard at what this project links, or at what you name (`bunny open scripts 12`)",
  ),
);

export const docsCommand = Command.make(
  "docs",
  {
    topic: Argument.String("topic").pipe(
      Argument.withDescription(`A product: ${names("docs")}. Default: the one bunny.jsonc links`),
      Argument.optional,
    ),
    print: printFlag,
  },
  ({ topic, print }) =>
    Effect.gen(function* () {
      yield* openOrPrint(yield* docsFor(Option.getOrUndefined(topic)), print);
    }).pipe(handled),
).pipe(Command.withDescription("Open the bunny.net documentation for a product, or the one this project uses"));
