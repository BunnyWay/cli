import type { FakeApiHandler } from "./fake-api.ts";

export interface SeenRequest {
  readonly method: string;
  readonly url: string;
  readonly accessKey: string | null;
  /** The names of every header received, lower-cased and sorted. */
  readonly headers: ReadonlyArray<string>;
  readonly body: unknown;
}

export interface ExampleFake {
  readonly handler: FakeApiHandler;
  /** Every request received, in order, with its parsed body. */
  readonly seen: () => ReadonlyArray<SeenRequest>;
  /** The ids of the widgets held. */
  readonly widgets: () => ReadonlyArray<number>;
  /** Answer the next request with this instead of the fake's own reply. The request is still applied. */
  readonly answerNext: (reply: () => Response) => void;
}

interface StoredWidget {
  Id: number;
  Name: string;
  DeploymentKey: string;
  DateCreated: string;
}

/**
 * A stateful fake of the example API, as strict as an API is: it stores
 * what it is sent, refuses an unknown id, and answers a removal with an
 * empty 204.
 */
export const exampleFake = (
  options: { readonly deploymentKey?: string } = {},
): ExampleFake => {
  const deploymentKey = options.deploymentKey ?? "example-deployment-key";
  const widgets = new Map<number, StoredWidget>([
    [
      7,
      {
        Id: 7,
        Name: "seven",
        DeploymentKey: deploymentKey,
        DateCreated: "2026-01-02T03:04:05Z",
      },
    ],
  ]);
  const seen: SeenRequest[] = [];
  let override: (() => Response) | undefined;
  let nextId = 100;

  const reply = (request: Request, body: unknown): Response => {
    const url = new URL(request.url);
    const [, resource, rawId] = url.pathname.split("/");
    if (resource !== "widget") return new Response(null, { status: 501 });
    if (request.method === "POST" && rawId === undefined) {
      const name =
        typeof body === "object" && body !== null && "Name" in body
          ? String(body.Name)
          : "";
      if ([...widgets.values()].some((widget) => widget.Name === name)) {
        return Response.json(
          {
            ErrorKey: "widget.name_taken",
            Field: "Name",
            Message: "A widget with this name already exists.",
          },
          { status: 400 },
        );
      }
      const widget = {
        Id: nextId++,
        Name: name,
        DeploymentKey: deploymentKey,
        DateCreated: "2026-02-03T04:05:06Z",
      };
      widgets.set(widget.Id, widget);
      return Response.json(widget, { status: 201 });
    }
    const id = Number(rawId);
    const widget = widgets.get(id);
    if (widget === undefined) return new Response(null, { status: 404 });
    if (request.method === "GET") return Response.json(widget);
    if (request.method === "DELETE") {
      widgets.delete(id);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  };

  return {
    seen: () => [...seen],
    widgets: () => [...widgets.keys()],
    answerNext: (next) => {
      override = next;
    },
    handler: async (request) => {
      const text = await request.text();
      const body: unknown = text === "" ? undefined : JSON.parse(text);
      seen.push({
        method: request.method,
        url: request.url,
        accessKey: request.headers.get("AccessKey"),
        headers: [...request.headers.keys()].sort(),
        body,
      });
      if (request.headers.get("AccessKey") === null) {
        return new Response(null, { status: 401 });
      }
      const own = reply(request, body);
      const forced = override;
      override = undefined;
      return forced === undefined ? own : forced();
    },
  };
};
