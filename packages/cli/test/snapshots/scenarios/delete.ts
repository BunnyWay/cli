import {
  atTerminal,
  GAMMA,
  LINKED_GAMMA,
  MISSING,
  spawned,
} from "./helpers.ts";

export const deleteScenarios = [
  spawned(
    "delete/force",
    `scripts delete ${GAMMA} --force`,
    "The script is read, then deleted; a success line on stderr.",
  ),
  spawned(
    "delete/force-json",
    `scripts delete ${GAMMA} --force --output json`,
    "The deletion document.",
  ),
  spawned(
    "delete/alias-rm-short-force",
    `scripts rm ${GAMMA} -f`,
    "The `rm` alias and `-f`.",
  ),
  spawned(
    "delete/linked",
    "scripts delete --force --output json",
    "With no id the linked script is deleted; the manifest stays.",
    { files: LINKED_GAMMA },
  ),
  spawned(
    "delete/no-id-logged-out",
    "scripts delete --force",
    "The id is resolved before the login check: the missing id is what is reported.",
    { auth: "none" },
  ),
  spawned(
    "delete/logged-out",
    `scripts delete ${GAMMA} --force`,
    "With an id, the missing login is reported and no request is sent.",
    { auth: "none" },
  ),
  spawned(
    "delete/not-found-json",
    `scripts delete ${MISSING} --force --output json`,
    "A missing script: `status: 404` and the `field` of the API's error body, no delete sent.",
    { declared: ["D20"] },
  ),
  spawned(
    "delete/no-force-no-terminal",
    `scripts delete ${GAMMA}`,
    "Without --force and without a terminal the gate fails with the --force hint after reading the script; nothing is deleted.",
  ),
  spawned(
    "delete/no-force-no-terminal-json",
    `scripts delete ${GAMMA} --output json`,
    "The same under JSON: a blank line, then the error document.",
  ),
  atTerminal(
    "delete/confirmed",
    `scripts delete ${GAMMA}`,
    [true, "gamma-bare"],
    "Both confirmations given: deleted.",
  ),
  atTerminal(
    "delete/declined",
    `scripts delete ${GAMMA}`,
    [false],
    "The first confirmation declined: `Cancelled.` on stdout, exit 0, no delete.",
  ),
  atTerminal(
    "delete/wrong-name",
    `scripts delete ${GAMMA}`,
    [true, "not-the-name"],
    "The typed name does not match: `Cancelled.`, exit 0, no delete.",
  ),
  atTerminal(
    "delete/confirmed-under-json",
    `scripts delete ${GAMMA} --output json`,
    [],
    "Under JSON nobody is asked, even at a terminal: --force is required, and nothing is deleted (D4). Before the move the two confirmations opened.",
    { declared: ["D4"] },
  ),
];
