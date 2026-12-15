import type { Overlay } from "./types.ts";

/** `bunny sandbox`: hand-written over the sandbox SDK; the endpoint calls it makes through the catalogue. */
export default {
  api: "magic-containers",
  calls: {
    ListApplicationEndpoints: "sandbox.endpoints.list",
    DeleteApplicationEndpoint: "sandbox.endpoints.delete",
  },
} satisfies Overlay;
