/** Types for the Edge Scripting SDK, which the runtime provides. Bundled as an external. */
declare module "@bunny.net/edgescript-sdk" {
  export const net: { http: { serve(handler: (request: Request) => Response | Promise<Response>): void } };
}
