import { readFileSync } from "node:fs";
import { flag } from "@/core/cli-spec/spec.ts";
import { UserError } from "@/core/errors.ts";
import {
  PLAYER_CONTROLS,
  PLAYER_DEFAULTS,
  type PlayerChanges,
  type PlayerControl,
} from "@/tools/stream/index.ts";
import { parseCsvFlag } from "../flags.ts";

const CONTROLS_OFF = "controls-off";

export interface PlayerFlags {
  language?: string;
  font?: string;
  color?: string;
  captionColor?: string;
  captionBackground?: string;
  captionSize?: number;
  /** A CSV list, `""` for `--controls` alone (restore defaults), or `false` for `--no-controls`. */
  controls?: string | false;
  speeds?: string;
  customHtml?: string;
  heatmap?: boolean;
  rememberPosition?: boolean;
  compactControls?: boolean;
  legacyPlayer?: boolean;
  playerVersion?: number;
  captionsInPlaylist?: boolean;
}

/** The player flags: the keys are the handler's, the first name the flag. */
export const PLAYER_FLAGS = {
  language: flag.string(
    "language",
    "Player UI language, as an ISO 639-1 code (e.g. en)",
  ),
  font: flag.string("font", "Font family, e.g. Rubik"),
  color: flag.string("color", "Primary control colour, e.g. #FF7755"),
  captionColor: flag.string(
    "caption-color",
    "Caption text colour, e.g. #FFFFFF",
  ),
  captionBackground: flag.string(
    "caption-background",
    "Caption background colour, e.g. #000000",
  ),
  captionSize: flag.number("caption-size", "Caption font size"),
  controls: flag.string(
    "controls",
    `Controls to show, comma-separated (${PLAYER_CONTROLS.join(", ")}). Alone, restores the defaults; --no-controls turns every control off`,
  ),
  noControls: {
    ...flag.boolean(CONTROLS_OFF, "Turn every control off"),
    hidden: true as const,
  },
  speeds: flag.string(
    "speeds",
    "Playback speeds, comma-separated: presets 0.25-4 or custom values like 1.15",
  ),
  customHtml: flag.string(
    "custom-html",
    "File with custom HTML/CSS for the player head",
  ),
  heatmap: flag.boolean("heatmap", "Show the watch-time heatmap"),
  rememberPosition: flag.boolean(
    "remember-position",
    "Resume where the viewer left off",
  ),
  compactControls: flag.boolean(
    "compact-controls",
    "Use the smaller player UI",
  ),
  legacyPlayer: flag.boolean(
    "legacy-player",
    "Use the legacy player (PlayerVersion 1); --no-legacy-player uses the current one (2)",
  ),
  playerVersion: {
    ...flag.number(
      "player-version",
      "Raw PlayerVersion: 1 = legacy, 2 = current",
    ),
    choices: ["1", "2"],
  },
  captionsInPlaylist: flag.boolean(
    "captions-in-playlist",
    "Signal captions in the HLS master playlist for third-party players",
  ),
};

/**
 * `--controls` alone means "the defaults" and `--no-controls` "none", which a
 * string flag cannot say: the words are rewritten before parsing.
 */
export function rewriteControlsArgs(
  args: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return args.flatMap((word, index) => {
    if (word === "--no-controls") return [`--${CONTROLS_OFF}`];
    if (word !== "--controls") return [word];
    const next = args[index + 1];
    return next === undefined || next.startsWith("-")
      ? ["--controls="]
      : [word];
  });
}

/** The flags as the parser hands them over, folded into {@link PlayerFlags}. */
export function playerFlagsFrom(
  values: Omit<PlayerFlags, "controls"> & {
    controls?: string;
    noControls?: boolean;
  },
): PlayerFlags {
  const { noControls, ...rest } = values;
  return noControls ? { ...rest, controls: false } : rest;
}

function parseControls(value: string | false): PlayerChanges["controls"] {
  if (value === false) return false;
  // `--controls` with no value restores the default set.
  if (value.trim() === "")
    return [...PLAYER_DEFAULTS.controls] as PlayerControl[];
  const entries = parseCsvFlag(value).map((entry) => entry.toLowerCase());
  const invalid = entries.filter(
    (entry) => !(PLAYER_CONTROLS as readonly string[]).includes(entry),
  );
  if (invalid.length > 0) {
    throw new UserError(
      `Invalid --controls value(s): ${invalid.join(", ")}.`,
      `Valid values: ${PLAYER_CONTROLS.join(", ")}.`,
    );
  }
  return entries as PlayerControl[];
}

/** Turn the flags into tool changes, validating as early as possible. Only passed flags appear. */
export function playerChangesFromFlags(flags: PlayerFlags): PlayerChanges {
  const changes: PlayerChanges = {};
  if (flags.language !== undefined) changes.language = flags.language.trim();
  if (flags.font !== undefined) changes.font = flags.font;
  if (flags.color !== undefined) changes.color = flags.color;
  if (flags.captionColor !== undefined)
    changes.captionColor = flags.captionColor;
  if (flags.captionBackground !== undefined)
    changes.captionBackground = flags.captionBackground;
  if (flags.captionSize !== undefined) changes.captionSize = flags.captionSize;
  if (flags.controls !== undefined)
    changes.controls = parseControls(flags.controls);
  if (flags.speeds !== undefined) changes.speeds = parseCsvFlag(flags.speeds);
  if (flags.customHtml !== undefined) {
    try {
      changes.customHtml = readFileSync(flags.customHtml, "utf8");
    } catch {
      throw new UserError(
        `Could not read --custom-html file ${flags.customHtml}.`,
      );
    }
  }
  if (flags.heatmap !== undefined) changes.heatmap = flags.heatmap;
  if (flags.rememberPosition !== undefined)
    changes.rememberPosition = flags.rememberPosition;
  if (flags.compactControls !== undefined)
    changes.compactControls = flags.compactControls;
  if (flags.legacyPlayer !== undefined && flags.playerVersion !== undefined) {
    throw new UserError(
      "Pass either --legacy-player/--no-legacy-player or --player-version, not both.",
    );
  }
  if (flags.legacyPlayer !== undefined)
    changes.playerVersion = flags.legacyPlayer ? 1 : 2;
  if (flags.playerVersion !== undefined) {
    if (flags.playerVersion !== 1 && flags.playerVersion !== 2) {
      throw new UserError(
        "--player-version must be 1 (legacy) or 2 (current).",
      );
    }
    changes.playerVersion = flags.playerVersion;
  }
  if (flags.captionsInPlaylist !== undefined)
    changes.captionsInPlaylist = flags.captionsInPlaylist;
  return changes;
}
