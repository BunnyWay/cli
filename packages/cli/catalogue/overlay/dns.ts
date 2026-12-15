import type { Overlay } from "./types.ts";

/** `bunny dns`: commands generated into the hand-written family. */
export default {
  api: "core",
  commands: {
    DnsZonePublic_CheckAvailability: "dns zone check-availability",
  },
  dx: {
    "dns zone check-availability": {
      describe: "Check whether a domain can be added as a DNS zone.",
      positional: ["Name"],
      ask: ["Name"],
      spinner: "Checking",
      examples: [
        [
          "$0 dns zone check-availability example.com",
          "Can example.com be added?",
        ],
      ],
    },
  },
} satisfies Overlay;
