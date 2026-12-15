import { expect, test } from "bun:test";
import {
  captionlessError,
  hasCaptions,
  offerTranscription,
  smartTranscriptionEstimate,
  transcribeSettingsForSmart,
} from "@/commands/stream/smart-transcribe.ts";
import { terminal } from "@/commands/stream/test-layer.ts";
import type { VideoModel } from "@/commands/stream/videos-api.ts";
import type { UserError } from "@/core/errors.ts";
import { smartGenerateBody } from "./smart.ts";

const VIDEO = {
  videoLibraryId: 4321,
  guid: "video-guid",
  title: "clip.mp4",
  status: 4,
  length: 720,
} as VideoModel;

const LIBRARY = { TranscribingCaptionLanguages: ["de", "fr"] };

// An all-false body bills nothing but reads as success; a source language alone is still nothing to generate.
test("smartGenerateBody requires at least one generation flag", () => {
  expect(() =>
    smartGenerateBody({ sourceLanguage: "en", title: false }),
  ).toThrow("Nothing to generate.");
});

test("hasCaptions tells a transcribed video from a captionless one", () => {
  expect(hasCaptions(VIDEO)).toBe(false);
  expect(
    hasCaptions({ ...VIDEO, captions: [{ srclang: "en", label: "English" }] }),
  ).toBe(true);
});

// Transcribing with the same generate flags produces the same fields, so one request does both.
test("transcribeSettingsForSmart carries the generate flags and source language", () => {
  expect(
    transcribeSettingsForSmart({
      generateTitle: true,
      generateChapters: true,
      sourceLanguage: "en",
    }),
  ).toEqual({
    generateTitle: true,
    generateChapters: true,
    sourceLanguage: "en",
  });
});

// The estimate bills the library's default languages plus the auto-detected source transcript.
test("smartTranscriptionEstimate uses the library's languages and bills the source", () => {
  expect(smartTranscriptionEstimate(VIDEO, LIBRARY)).toEqual({
    minutes: 12,
    languages: ["de", "fr"],
    sourceDetected: true,
    cost: { min: 2.4, max: 3.6 },
  });
});

// Unattended runs can't approve a charge, so they stop with the cost and the opt-in flag.
test("captionlessError names the cost and the --transcribe opt-in", () => {
  const error = captionlessError(
    VIDEO,
    smartTranscriptionEstimate(VIDEO, LIBRARY),
  ) as UserError;
  expect(error.message).toContain(
    "clip.mp4 has no captions, and smart generation needs a transcript.",
  );
  expect(error.message).toContain(
    "About $2.40–$3.60 for de, fr plus the auto-detected source language",
  );
  expect(error.hint).toContain("--transcribe");
});

test("offerTranscription errors unattended without --transcribe", async () => {
  await expect(
    terminal().run(
      offerTranscription(
        VIDEO,
        LIBRARY,
        { generateTitle: true },
        { output: "json" },
      ),
    ),
  ).rejects.toThrow("smart generation needs a transcript");
});

// --transcribe pre-approves the charge, so nothing is prompted.
test("offerTranscription returns the transcribe settings with --transcribe", async () => {
  expect(
    await terminal().run(
      offerTranscription(
        VIDEO,
        LIBRARY,
        { generateTitle: true },
        { output: "json", transcribe: true },
      ),
    ),
  ).toEqual({ generateTitle: true });
});

// A known spoken language is billed once, even when it is also a library default.
test("smartTranscriptionEstimate counts a known source language once", () => {
  expect(
    smartTranscriptionEstimate(
      VIDEO,
      { TranscribingCaptionLanguages: ["en", "de"] },
      "en",
    ),
  ).toEqual({
    minutes: 12,
    languages: ["en", "de"],
    sourceDetected: false,
    cost: { min: 2.4, max: 2.4 },
  });
});

// `--source-language en-auto` on a captionless video transcribes English.
test("transcribeSettingsForSmart turns an -auto track into the spoken language", () => {
  expect(
    transcribeSettingsForSmart({
      generateTitle: true,
      sourceLanguage: "en-auto",
    }),
  ).toEqual({ generateTitle: true, sourceLanguage: "en" });
});

// Declining the offer sends nothing; it is a normal outcome, not a failure.
test("offerTranscription asks interactively and a no returns null", async () => {
  const term = terminal({ interactive: true, answers: [false] });
  expect(
    await term.run(
      offerTranscription(VIDEO, LIBRARY, { generateTitle: true }, {}),
    ),
  ).toBeNull();
  expect(term.prompt.asked()[0]?.operation).toBe("offer");
});
