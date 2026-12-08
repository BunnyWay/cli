import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { countLiteral } from "./literal-search.ts";
import { FIXTURES_DIRECTORY, replayOnFake } from "./replay.ts";
import {
  ENUM_FIELDS,
  formatJson,
  isKeptErrorText,
  KEPT_ERROR_MESSAGES,
  knownKeys,
  sanitiseCapture,
  sessionLiterals,
} from "./sanitise.ts";
import { scanText } from "./scan.ts";
import {
  compareValues,
  dateClassOf,
  describeDateClass,
  fakeDate,
  sameFraction,
} from "./shape.ts";
import type { Capture, Exchange, RecordedResponse } from "./types.ts";

/** Pieces of values a real account would hold, assembled so this file passes the scan. */
const dotted = (...parts: Array<string | number>) => parts.join(".");
const hex = (length: number) => "0123456789abcdef".repeat(8).slice(0, length);
const REAL = {
  name: "payments-edge-router",
  hostname: dotted("checkout", "acme-payments", "io"),
  email: `dev@${dotted("acme-payments", "io")}`,
  key: [hex(8), hex(4), hex(4), hex(4), hex(12)].join("-"),
  pem: `${"-".repeat(5)}BEGIN PRIVATE KEY${"-".repeat(5)}`,
  address: dotted(185, 93, 1, 244),
  code: "export default () => fetch('/internal/billing')",
};

function json(body: unknown, status = 200): RecordedResponse {
  return {
    status,
    contentType: "application/json; charset=utf-8",
    bodyKind: "json",
    body,
  };
}

function capture(...exchanges: Exchange[]): Capture {
  return {
    session: "script",
    options: { issue: false },
    complete: true,
    exchanges,
  };
}

function get(
  label: string,
  path: string,
  response: RecordedResponse,
): Exchange {
  return {
    label,
    request: { method: "GET", path, query: [], body: null },
    response,
  };
}

describe("every value is replaced by a fake of its kind", () => {
  const raw = capture(
    get(
      "script/get",
      "/compute/script/482913",
      json({
        Id: 482913,
        Name: REAL.name,
        LastModified: "2026-10-30T09:41:17.482",
        ScriptType: 1,
        CurrentReleaseId: null,
        Deleted: false,
        MonthlyCost: 0.0421,
        DefaultHostname: REAL.hostname,
        DeploymentKey: REAL.key,
        Integration: { AuthorEmail: REAL.email, Certificate: REAL.pem },
        EdgeScriptVariables: [
          {
            Id: 71,
            Name: "STRIPE_ACCOUNT",
            DefaultValue: "acct_live",
            Required: true,
          },
          { Id: 72, Name: "REGION", DefaultValue: "eu-west", Required: false },
          { Id: 73, Name: "EMPTY", DefaultValue: null, Required: false },
        ],
        BlockedIps: [REAL.address, dotted(185, 93, 1, 245)],
      }),
    ),
  );
  const { fixture, findings } = sanitiseCapture(raw);
  const [exchange] = fixture.exchanges;

  test("the whole fixture, value by value", () => {
    expect(exchange).toEqual({
      label: "script/get",
      source: "recording",
      request: {
        method: "GET",
        path: "/compute/script/{id}",
        query: [],
        body: null,
      },
      response: {
        status: 200,
        contentType: "application/json; charset=utf-8",
        bodyKind: "json",
        body: {
          Id: 1,
          Name: "string",
          LastModified: "2001-02-03T04:05:06.123",
          ScriptType: 1,
          CurrentReleaseId: null,
          Deleted: false,
          MonthlyCost: 1.5,
          DefaultHostname: "string",
          DeploymentKey: "string",
          Integration: { AuthorEmail: "string", Certificate: "string" },
          // Two shapes among three variables: a string value and a null one.
          EdgeScriptVariables: [
            { Id: 1, Name: "string", DefaultValue: "string", Required: true },
            { Id: 1, Name: "string", DefaultValue: null, Required: false },
          ],
          BlockedIps: ["string"],
        },
      },
    });
  });

  test("nothing of the account is left, in the fixture or the findings", () => {
    const written = `${JSON.stringify(fixture)}\n${findings.join("\n")}`;
    for (const value of [
      ...Object.values(REAL),
      "482913",
      "STRIPE_ACCOUNT",
      "acct_live",
      "eu-west",
      "0421",
      "09:41",
    ]) {
      expect([value.length, countLiteral(written, value)]).toEqual([
        value.length,
        0,
      ]);
    }
    expect(scanText(written)).toEqual([]);
  });

  test("the findings say what the date looked like, not what it was", () => {
    expect(findings).toContain(
      "  GET /compute/script/{id} LastModified: zone-less, 3 fractional digits",
    );
    expect(findings).toContain("  GET /compute/script/{id} CurrentReleaseId");
    expect(findings).toContain("  GET /compute/script/{id} MonthlyCost");
    expect(findings).toContain("  GET /compute/script/{id} ScriptType: 1");
    expect(findings).toContain(
      "  script/get: 200, application/json; charset=utf-8, JSON object with 12 keys",
    );
  });
});

describe("what is kept, and only that", () => {
  test("enum fields keep a small integer and nothing else", () => {
    expect(ENUM_FIELDS).toEqual([
      "ScriptType",
      "Status",
      "CertificateProvisionType",
      "CertificateKeyType",
    ]);
    const { fixture } = sanitiseCapture(
      capture(
        get(
          "pullzone/get",
          "/pullzone/55",
          json({
            Status: 7,
            CertificateProvisionType: 9,
            CertificateKeyType: 1,
            ScriptType: 123456,
            Type: 4,
            Hostnames: [{ CertificateKeyType: 0 }, { CertificateKeyType: 1 }],
          }),
        ),
      ),
    );
    expect(fixture.exchanges[0]?.response.body).toEqual({
      Status: 7,
      CertificateProvisionType: 9,
      CertificateKeyType: 1,
      // Out of range for an enum: treated as any other number.
      ScriptType: 1,
      // Not on the list.
      Type: 1,
      // Elements that differ by an enum value are distinct shapes.
      Hostnames: [{ CertificateKeyType: 0 }, { CertificateKeyType: 1 }],
    });
  });

  test("a date keeps its format class and loses its instant", () => {
    const forms = [
      "2026-10-30T09:41:17Z",
      "2026-10-30T09:41:17.4Z",
      "2026-10-30T09:41:17.482913Z",
      "2026-10-30T09:41:17+02:00",
      "2026-10-30T09:41:17.48-05:30",
      "2026-10-30T09:41:17",
      "2026-10-30T09:41:17.4829137",
      "0001-01-01T00:00:00",
      "0001-01-01T00:00:00Z",
      "2026-10-30",
    ];
    const { fixture } = sanitiseCapture(
      capture(get("script/get", "/compute/script/1", json({ Items: forms }))),
    );
    const body = fixture.exchanges[0]?.response.body as { Items: string[] };
    expect(body.Items).toEqual([
      "2001-02-03T04:05:06Z",
      "2001-02-03T04:05:06.1Z",
      "2001-02-03T04:05:06.123456Z",
      "2001-02-03T04:05:06+01:00",
      "2001-02-03T04:05:06.12+01:00",
      "2001-02-03T04:05:06",
      "2001-02-03T04:05:06.1234567",
      "0001-01-01T00:00:00",
      "0001-01-01T00:00:00Z",
      "2001-02-03",
    ]);
    forms.forEach((form, index) => {
      const before = dateClassOf(form);
      const after = dateClassOf(body.Items[index] ?? "");
      expect(before).not.toBeNull();
      expect(after).toEqual(before);
      expect(dateClassOf(fakeDate(before!))).toEqual(before);
    });
    expect(describeDateClass(dateClassOf("0001-01-01T00:00:00")!)).toBe(
      "zero date, zone-less, 0 fractional digits",
    );
  });

  test("a dictionary keyed by date loses its keys and keeps their format", () => {
    const { fixture } = sanitiseCapture(
      capture(
        get(
          "stats/date-only",
          "/compute/script/1/statistics",
          json({
            RequestsServedChart: {
              "2026-10-28T00:00:00Z": 1840,
              "2026-10-29T00:00:00Z": 2210,
              "2026-10-30T00:00:00Z": 12.5,
            },
            TotalCpuTimeChart: {},
          }),
        ),
      ),
    );
    expect(fixture.exchanges[0]?.response.body).toEqual({
      // One entry per kind of value: an integer, a number with a fraction.
      RequestsServedChart: {
        "2001-02-03T04:05:06Z": 1,
        "2001-02-04T04:05:06Z": 1.5,
      },
      TotalCpuTimeChart: {},
    });
  });

  test("a key that is not an identifier is replaced", () => {
    const { fixture } = sanitiseCapture(
      capture(
        get(
          "script/get",
          "/compute/script/1",
          json({ Hostnames: { [REAL.hostname]: 1, "eu west": 2, Name: 3 } }),
        ),
      ),
    );
    expect(fixture.exchanges[0]?.response.body).toEqual({
      Hostnames: { "key-1": 1, "key-2": 1, Name: 1 },
    });
  });

  test("a body that is not JSON is replaced whole", () => {
    const { fixture } = sanitiseCapture(
      capture(
        get("script/get", "/compute/script/1", {
          status: 502,
          contentType: `text/html; boundary=${REAL.name}`,
          bodyKind: "text",
          body: `<html>${REAL.hostname}</html>`,
        }),
      ),
    );
    expect(fixture.exchanges[0]?.response).toEqual({
      status: 502,
      contentType: "text/html",
      bodyKind: "text",
      body: "text",
    });
  });

  test("query values: a short list is kept, dates keep their format, the rest is replaced", () => {
    const { fixture } = sanitiseCapture(
      capture({
        label: "stats/iso",
        request: {
          method: "GET",
          path: "/compute/script/9/statistics",
          query: [
            { name: "dateFrom", value: "2026-10-24T00:00:00.000Z" },
            { name: "dateTo", value: "2026-10-30" },
            { name: "hourly", value: "true" },
            { name: "type", value: "1" },
            { name: "type", value: "2" },
            { name: "page", value: "3" },
            { name: "perPage", value: "1000" },
            { name: "search", value: REAL.hostname },
            { name: "hostname", value: REAL.hostname },
            { name: "type", value: REAL.name },
          ],
          body: null,
        },
        response: json({}),
      }),
    );
    expect(fixture.exchanges[0]?.request.query).toEqual([
      { name: "dateFrom", value: "2001-02-03T04:05:06.123Z" },
      { name: "dateTo", value: "2001-02-03" },
      { name: "hourly", value: "true" },
      { name: "type", value: "1" },
      { name: "type", value: "2" },
      { name: "page", value: "3" },
      { name: "perPage", value: "1000" },
      { name: "search", value: "string" },
      { name: "hostname", value: "string" },
      { name: "type", value: "string" },
    ]);
  });

  test("a request body is sanitised like a response", () => {
    const { fixture } = sanitiseCapture(
      capture({
        label: "secret/upsert/create",
        request: {
          method: "PUT",
          path: "/compute/script/9/secrets",
          query: [],
          body: { Name: "PAYMENT_TOKEN", Secret: "a-value-nobody-should-see" },
        },
        response: {
          status: 204,
          contentType: null,
          bodyKind: "empty",
          body: null,
        },
      }),
    );
    expect(fixture.exchanges[0]?.request.body).toEqual({
      Name: "string",
      Secret: "string",
    });
  });

  test("a path outside the route table is refused, and not quoted", () => {
    const stray = get("script/get", `/account/${REAL.name}/billing`, json({}));
    expect(() => sanitiseCapture(capture(stray))).toThrow(
      'Exchange 0 ("script/get") has a path no route in routes.ts matches.',
    );
  });
});

describe("error text", () => {
  const refusal = (path: string, body: unknown, request: unknown = null) =>
    capture({
      label: "hostname/add/duplicate",
      request: { method: "POST", path, query: [], body: request },
      response: json(body, 400),
    });
  const harmless = {
    ErrorKey: "pullzone.hostname_already_registered",
    Field: "Hostname",
    Message: "The hostname is already registered.",
  };

  test("a message is replaced, however harmless it reads, until it is on the list", () => {
    const { fixture, findings } = sanitiseCapture(
      refusal("/pullzone/55/addHostname", harmless),
      // The list as it was before this sentence joined it.
      {
        keptMessages: KEPT_ERROR_MESSAGES.filter(
          (one) => one !== harmless.Message,
        ),
      },
    );
    expect(fixture.exchanges[0]?.response.body).toEqual({
      ErrorKey: "pullzone.hostname_already_registered",
      // One word: nothing tells a field's name from a zone's.
      Field: "string",
      Message: "string",
    });
    expect(findings).toContain(
      "  hostname/add/duplicate Message: replaced (not on the list of kept messages)",
    );
    expect(findings).toContain("  hostname/add/duplicate ErrorKey: kept");
  });

  test("the list of kept messages is these ten sentences, and each names nothing", () => {
    // An addition is a decision: the owner has seen the sentence in full, and this list changes with it.
    expect(KEPT_ERROR_MESSAGES).toEqual([
      "The requested Edge Script was not found",
      "The requested environment variable was not found",
      "The requested secret was not found",
      "Authentication is required.",
      "Authorization has been denied for this request.",
      "The requested Pull Zone was not found",
      "The requested hostname was not found",
      "An error has occurred.",
      "The hostname is already registered.",
      "The requested hostname does not support SSL",
    ]);
    // The committed recordings hold each one: a list entry no fixture carries compares nothing.
    const fixture = ["script.json", "pullzone.json"]
      .map((file) => readFileSync(join(FIXTURES_DIRECTORY, file), "utf8"))
      .join("\n");
    for (const message of KEPT_ERROR_MESSAGES) {
      expect(fixture).toContain(`"Message": ${JSON.stringify(message)}`);
      expect(scanText(message)).toEqual([]);
      expect(/\d/.test(message)).toBe(false);
    }
  });

  test("every text in a committed fixture's requests and answers is a placeholder, a placeholder date, a kept message or a kept code", () => {
    // A name typed into a fixture by hand passes the scan when it looks like a word: this is what refuses it.
    const exchanges = ["script.json", "creation.json", "pullzone.json"].flatMap(
      (file) =>
        (
          JSON.parse(readFileSync(join(FIXTURES_DIRECTORY, file), "utf8")) as {
            exchanges: Array<{
              request: { body: unknown };
              response: { body: unknown };
            }>;
          }
        ).exchanges,
    );
    // All three fixtures are read: 52 exchanges of the script session, 6 of the creation session, 18 of the pull-zone session.
    expect(exchanges.length).toBe(76);
    // A date is a placeholder when it is the fake date of its own form, in one of its variants.
    const isPlaceholderDate = (text: string): boolean => {
      const dateClass = dateClassOf(text);
      if (dateClass === null) return false;
      for (let variant = 0; variant < 10; variant++) {
        if (fakeDate(dateClass, variant) === text) return true;
      }
      return false;
    };
    const strange: string[] = [];
    const walk = (value: unknown, key: string | null, top: boolean): void => {
      if (typeof value === "string") {
        const known =
          value === "string" ||
          isPlaceholderDate(value) ||
          (top && key === "Message" && KEPT_ERROR_MESSAGES.includes(value)) ||
          (top &&
            (key === "ErrorKey" || key === "Field") &&
            isKeptErrorText(key, value, []));
        if (!known) strange.push(`${key}: ${value.length} characters`);
      } else if (Array.isArray(value)) {
        for (const element of value) walk(element, key, false);
      } else if (typeof value === "object" && value !== null) {
        for (const [name, inner] of Object.entries(value)) {
          if (dateClassOf(name) === null) walk(inner, name, false);
          else walk(inner, null, false);
        }
      }
    };
    for (const { request, response } of exchanges) {
      walk(request.body, null, false);
      const body = response.body;
      if (typeof body === "object" && body !== null && !Array.isArray(body)) {
        for (const [name, inner] of Object.entries(body))
          walk(inner, name, true);
      } else walk(body, null, false);
    }
    expect(strange).toEqual([]);
  });

  test("a message naming another zone and a person is not kept: no digit, nothing the session sent", () => {
    // A hostile capture: free text only the owner would recognise.
    const zone = "acme-billing-edge";
    const person = "Morgan Okonkwo-Reyes";
    const { fixture } = sanitiseCapture(
      refusal("/pullzone/55/addHostname", {
        ErrorKey: "pullzone.hostname_already_registered",
        Field: "Hostname",
        Message: `Already used by pull zone ${zone}, owned by ${person}.`,
      }),
    );
    const written = JSON.stringify(fixture);
    expect(countLiteral(written, zone)).toBe(0);
    expect(countLiteral(written, person)).toBe(0);
  });

  test("a message on the list is kept, word for word and only so", () => {
    const keptMessages = [harmless.Message];
    const kept = sanitiseCapture(
      refusal("/pullzone/55/addHostname", harmless),
      {
        keptMessages,
      },
    );
    expect(kept.fixture.exchanges[0]?.response.body).toEqual({
      ...harmless,
      Field: "string",
    });
    expect(kept.findings).toContain("  hostname/add/duplicate Message: kept");
    const near = sanitiseCapture(
      refusal("/pullzone/55/addHostname", {
        ...harmless,
        Message: `${harmless.Message} Ask ${REAL.name}.`,
      }),
      { keptMessages },
    );
    expect(near.fixture.exchanges[0]?.response.body).toEqual({
      ...harmless,
      Field: "string",
      Message: "string",
    });
  });

  test("ErrorKey and Field are kept only as a plain code", () => {
    const kept = (field: string, text: string, literals: string[] = []) =>
      isKeptErrorText(field, text, literals);
    expect(kept("ErrorKey", "pullzone.hostname_already_registered")).toBe(true);
    expect(kept("ErrorKey", "script.nothing_to_publish")).toBe(true);
    expect(kept("Field", "pull_zone_id")).toBe(true);
    // One word is kept for neither field: it may be a zone's name or a person's.
    expect(kept("Field", "Hostname")).toBe(false);
    expect(kept("ErrorKey", "AcmeBillingEdge")).toBe(false);
    expect(kept("Field", "Morgan")).toBe(false);
    // Joined words, one of them unknown to the spec and to the hand-written list.
    expect(kept("ErrorKey", "pullzone.owned_by_morgan")).toBe(false);
    expect(kept("ErrorKey", "acme.hostname_invalid")).toBe(false);
    expect(kept("Field", "morgan_okonkwo")).toBe(false);
    // Every code the fake API sends today is made of known words, but one: `pullZone.not_found` is spelt with a capital, which the rule for a plain code does not take, so the fixture holds a placeholder there.
    expect(kept("ErrorKey", "pullZone.not_found")).toBe(false);
    for (const code of [
      "script.name_required",
      "script.type_invalid",
      "script.name_taken",
      "script.code_required",
      "variable.name_conflict",
      "secret.value_required",
      "pullzone.hostname_not_found",
      "pullzone.hostname_already_registered",
      "pullzone.hostname_ssl_not_enabled",
      "pullzone.certificate_request_failed",
      "pullzone.hostname_not_removable",
    ]) {
      expect([code, kept("ErrorKey", code)]).toEqual([code, true]);
    }
    // Prose, a number, a name with a dash, a hostname, an over-long code.
    expect(kept("ErrorKey", "Owned by Morgan")).toBe(false);
    expect(kept("ErrorKey", "zone482913")).toBe(false);
    expect(kept("Field", "acme-billing-edge")).toBe(false);
    expect(kept("Field", REAL.hostname)).toBe(false);
    expect(kept("ErrorKey", "a".repeat(65))).toBe(false);
    // Something the session sent, whatever its shape.
    expect(kept("Field", "CONFORMANCE_VAR", ["conformance_var"])).toBe(false);
    // The list of messages does not open the other two fields, nor the reverse.
    expect(kept("Message", "Hostname")).toBe(false);
    expect(
      isKeptErrorText(
        "Message",
        "Nothing to publish",
        [],
        ["Nothing to publish"],
      ),
    ).toBe(true);
    expect(
      isKeptErrorText(
        "ErrorKey",
        "Nothing to publish",
        [],
        ["Nothing to publish"],
      ),
    ).toBe(false);
    expect(kept("Other", "pullzone.hostname_invalid")).toBe(false);
  });

  test("is never kept outside an error, or below its top level", () => {
    const body = {
      Message: "Nothing to publish",
      ErrorKey: "script.nothing_to_publish",
      Items: [
        {
          Message: "Nothing to publish",
          ErrorKey: "script.nothing_to_publish",
        },
      ],
    };
    const options = { keptMessages: ["Nothing to publish"] };
    const success = sanitiseCapture(
      capture(get("script/get", "/compute/script/1", json(body, 200))),
      options,
    );
    expect(success.fixture.exchanges[0]?.response.body).toEqual({
      Message: "string",
      ErrorKey: "string",
      Items: [{ Message: "string", ErrorKey: "string" }],
    });
    const failure = sanitiseCapture(
      capture(get("script/get", "/compute/script/1", json(body, 400))),
      options,
    );
    expect(failure.fixture.exchanges[0]?.response.body).toEqual({
      Message: "Nothing to publish",
      ErrorKey: "script.nothing_to_publish",
      Items: [{ Message: "string", ErrorKey: "string" }],
    });
  });
});

describe("object keys", () => {
  test("a key the API's spec names is kept; any other is data and is replaced", () => {
    const zone = "acme-billing-edge";
    const person = "MorganOkonkwo";
    const keyLike = "k3x9q0z7m2v8b1n6c4j5hk3x9q0z7m2v8b1n6c4";
    const { fixture, findings } = sanitiseCapture(
      capture(
        get(
          "pullzone/get",
          "/pullzone/55",
          json({
            Name: "x",
            Hostnames: [{ Value: "x", ForceSSL: true }],
            // Dictionaries: their keys come from the account.
            Owners: { [person]: 1, Name: 2 },
            Routing: { [zone]: { Enabled: true }, [keyLike]: null },
            [person]: "x",
          }),
        ),
      ),
    );
    expect(knownKeys().has("Owners")).toBe(false);
    expect(knownKeys().has("Routing")).toBe(false);
    expect(fixture.exchanges[0]?.response.body).toEqual({
      Name: "string",
      Hostnames: [{ Value: "string", ForceSSL: true }],
      "key-1": { "key-1": 1, Name: 1 },
      "key-2": { "key-1": { Enabled: true }, "key-2": null },
      "key-3": "string",
    });
    const written = `${JSON.stringify(fixture)}\n${findings.join("\n")}`;
    for (const value of [zone, person, keyLike, "Owners", "Routing"]) {
      expect([value, countLiteral(written, value)]).toEqual([value, 0]);
    }
    expect(findings).toContain("  pullzone/get: 6");
  });

  test("the list holds the keys the fake API serves and the sessions send", async () => {
    // Otherwise the fake's own answers would come out as key-N and compare as noise.
    for (const session of ["script", "creation", "pullzone"] as const) {
      const { fixture } = await replayOnFake(session, { issue: true });
      expect(JSON.stringify(fixture)).not.toContain('"key-');
    }
    expect(knownKeys().size).toBeGreaterThan(300);
  });
});

describe("the fixture's layout", () => {
  test("is the formatter's: objects one key per line, plain arrays on one line", () => {
    expect(
      formatJson({
        a: [],
        b: {},
        c: [1, 1.5, "string", true, null],
        d: [{ e: 1 }, {}],
        f: { g: ["string"] },
      }),
    ).toBe(
      [
        "{",
        '  "a": [],',
        '  "b": {},',
        '  "c": [1, 1.5, "string", true, null],',
        '  "d": [',
        "    {",
        '      "e": 1',
        "    },",
        "    {}",
        "  ],",
        '  "f": {',
        '    "g": ["string"]',
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  test("an array too long for one line is broken, one value per line", () => {
    const long = Array.from({ length: 12 }, (_, index) => `value-${index}`);
    const lines = formatJson({ list: long }).split("\n");
    expect(lines.length).toBe(12 + 5);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(80);
    expect(JSON.parse(lines.join("\n"))).toEqual({ list: long });
  });

  test("the sanitiser starts no process", async () => {
    // A child would inherit the shell's environment, the recording key included.
    const source = await Bun.file(join(import.meta.dir, "sanitise.ts")).text();
    expect(/spawn|child_process|Bun\.\$|execPath/.test(source)).toBe(false);
  });
});

describe("the session's own literals", () => {
  test("are the path ids, the query values that are not kept and the strings sent", () => {
    const literals = sessionLiterals(
      capture({
        label: "variable/upsert/create",
        request: {
          method: "PUT",
          path: "/compute/script/482913/variables",
          query: [
            { name: "search", value: REAL.hostname },
            { name: "perPage", value: "1000" },
          ],
          body: { Name: "CONFORMANCE_VAR", DefaultValue: "fake-value" },
        },
        response: json({}),
      }),
    );
    expect(literals.sort()).toEqual(
      ["482913", "CONFORMANCE_VAR", "fake-value", REAL.hostname].sort(),
    );
  });

  test("none survives a session recorded on the fake", async () => {
    for (const session of ["script", "creation", "pullzone"] as const) {
      const { result, fixture } = await replayOnFake(session, { issue: true });
      const { findings } = sanitiseCapture(result.capture);
      const written = `${JSON.stringify(fixture)}\n${findings.join("\n")}`;
      const literals = sessionLiterals(result.capture);
      // The creation session sends three: its script's name, and the ids of the script and of its zone in the paths.
      expect(literals.length).toBeGreaterThanOrEqual(
        session === "creation" ? 3 : 6,
      );
      const found = literals.filter(
        (literal) => countLiteral(written, literal) > 0,
      );
      // By length, in case one is ever real.
      expect(found.map((literal) => literal.length)).toEqual([]);
    }
  });
});

describe("the findings of a session recorded on the fake", () => {
  test("script: the findings are those of the committed recording, eight named lines aside", async () => {
    const { result } = await replayOnFake("script", { issue: false });
    const { findings } = sanitiseCapture(result.capture);
    const recorded = readFileSync(
      join(FIXTURES_DIRECTORY, "script.findings.txt"),
      "utf-8",
    )
      .trimEnd()
      .split("\n");
    // Counts, flags and order are in the findings and nowhere in the fixture: this is what ties the fake to them.
    // One shared line says less than it seems: "order by DateReleased: neither" is written for tied dates as for disordered ones.
    expect(recorded.filter((line) => !findings.includes(line))).toEqual([
      // The recorded account lists scripts of both kinds, and some with no deployment key; the replay's holds the session's script alone.
      "  GET /compute/script Items[].ScriptType: 1 | 2",
      "  GET /compute/script Items[].DeploymentKey",
      // The recorded account has scripts that cost a fraction of a unit; the session's script cost nothing.
      "  GET /compute/script Items[].MonthlyCost",
      // Releases made within one second came back in no order of id; the fake's clock does not move and it lists the newest first.
      "  releases order by Id: neither ascending nor descending",
      // A month back from the recording's day is 32 days; from the fake's today, in March, it is 29.
      "  stats/no-dates: RequestsServedChart 32 buckets, AverageCpuTimeChart 0 buckets, TotalCpuTimeChart 32 buckets",
    ]);
    expect(findings.filter((line) => !recorded.includes(line))).toEqual([
      "  GET /compute/script Items[].ScriptType: 1",
      "  releases order by Id: descending",
      "  stats/no-dates: RequestsServedChart 29 buckets, AverageCpuTimeChart 0 buckets, TotalCpuTimeChart 29 buckets",
    ]);
    expect(scanText(findings.join("\n"))).toEqual([]);
  });

  test("a number under an enum's name is printed only when it is small: a larger one could be an id", () => {
    const body = {
      Status: 482913077,
      Items: [{ Status: 2, Nested: { Status: 482913078 } }],
      // The edges: a fraction below the bound, a large negative, the first number past it, the last one printed, and -1.
      Edges: [
        { ScriptType: 1.5 },
        { CertificateKeyType: -482913 },
        { CertificateProvisionType: 100 },
      ],
      Last: { Status: 99 },
      Unset: { Status: -1 },
    };
    const { findings } = sanitiseCapture({
      session: "pullzone",
      options: { issue: false },
      complete: true,
      exchanges: [
        {
          label: "dnszone/list",
          request: { method: "GET", path: "/dnszone", query: [], body: null },
          response: {
            status: 200,
            contentType: "application/json",
            bodyKind: "json",
            body,
          },
        },
      ],
    });
    const written = findings.join("\n");
    expect(written).not.toContain("48291307");
    expect(written).toContain("  GET /dnszone Status: (not an enum value)");
    expect(written).toContain("  GET /dnszone Items[].Status: 2");
    // A key the spec does not name is written `(key)`.
    for (const name of [
      "ScriptType",
      "CertificateKeyType",
      "CertificateProvisionType",
    ]) {
      expect(written).toContain(
        `  GET /dnszone (key)[].${name}: (not an enum value)`,
      );
    }
    expect(written).toContain("  GET /dnszone (key) > Status: -1 | 99");
    expect(written).not.toContain("482913");
  });

  test("a field inside an object inside a list is named without a dotted pair, which the scan would take for a hostname", () => {
    // Production's DNS zones hold records with a nested object; staging's had none, and the sanitiser refused its own findings.
    const { findings } = sanitiseCapture({
      session: "pullzone",
      options: { issue: false },
      complete: true,
      exchanges: [
        {
          label: "dnszone/list",
          request: {
            method: "GET",
            path: "/dnszone",
            query: [],
            body: null,
          },
          response: {
            status: 200,
            contentType: "application/json",
            bodyKind: "json",
            body: {
              Items: [
                {
                  Id: 1,
                  Records: [
                    { GeolocationInfo: { Latitude: 48.5, City: null } },
                  ],
                },
              ],
            },
          },
        },
      ],
    });
    expect(findings).toContain(
      "  GET /dnszone Items[].Records[].GeolocationInfo > Latitude",
    );
    expect(findings).toContain(
      "  GET /dnszone Items[].Records[].GeolocationInfo > City",
    );
    expect(findings.join("\n")).not.toContain("GeolocationInfo.");
    expect(scanText(findings.join("\n"))).toEqual([]);
  });

  test("pullzone: every answer's status and kind, the error text kept, and what the session settles are those of the committed recording", async () => {
    // An account with a DNS zone for a parent of the domain and none for the domain, as staging's was; production's, whose fixture is committed, had neither. Both searches returned no zone.
    const { result } = await replayOnFake(
      "pullzone",
      { issue: false },
      undefined,
      { matchingDnsZone: false, otherDnsZone: true },
    );
    const { findings } = sanitiseCapture(result.capture);
    const recorded = readFileSync(
      join(FIXTURES_DIRECTORY, "pullzone.findings.txt"),
      "utf8",
    )
      .trimEnd()
      .split("\n");
    // A pull zone and a DNS zone of the fake hold the keys the commands read, not the API's hundred and seventy: the count is left out.
    const section = (lines: string[], title: string, strip: boolean) => {
      const start = lines.indexOf(title);
      const end = lines.indexOf("", start);
      return lines
        .slice(start + 1, end === -1 ? undefined : end)
        .map((line) => (strip ? line.replace(/ with \d+ keys$/, "") : line));
    };
    for (const [title, strip] of [
      ["What each request got:", true],
      ["Error text:", false],
      ["What the session set out to settle:", false],
    ] as const) {
      expect([title, section(findings, title, strip)]).toEqual([
        title,
        section(recorded, title, strip),
      ]);
    }
    expect(
      section(recorded, "What the session set out to settle:", false),
    ).toContain(
      "  dnszone/search: a zone was returned no (the commands find a domain's zone by listing every zone; they send this search only for the id of a zone they have just created, which no session records)",
    );
    expect(scanText(findings.join("\n"))).toEqual([]);
  });

  test("creation: what the script links, the new zone, the taken name, and the zone after the script", async () => {
    const { result } = await replayOnFake("creation", { issue: false });
    const { findings } = sanitiseCapture(result.capture);
    expect(findings).toContain("Session: creation, 6 exchanges.");
    const start = findings.indexOf("What the session set out to settle:");
    expect(findings.slice(start + 1)).toEqual([
      "  creation/with-pull-zone: 1 linked pull zones, the first with Id number, PullZoneName string, DefaultHostname string",
      "  creation/get: 1 linked pull zones, the first with Id number, PullZoneName string, DefaultHostname string",
      "  the new pull zone: 2 hostnames, 1 of them system; the first has 10 keys, HasCertificate true, ForceSSL false",
      "  the script's hostnames: DefaultHostname https://<host>, SystemHostname https://<host>; the zone entry's DefaultHostname https://<host>, equal to the script's: yes",
      "  the zone's hostnames: all bare hosts, all managed: yes",
      "  the zone's system hostname is the script's SystemHostname without its scheme: yes",
      "  every other hostname of the zone is the script's DefaultHostname without its scheme: yes (1 other)",
      "  the zone's name starts with the script's name: yes",
      "  the second creation's answer: the name of the first: yes, an Id of its own: yes, 0 linked pull zones, DefaultHostname null",
      "  the new pull zone's EdgeScriptId: the Id of the script",
      "  a second script of the same name: 201, a json body",
      "  the pull zone's EdgeScriptId after its script was deleted: -1",
      "  the pull zone after its script was deleted: 200 (it outlives the script)",
    ]);
    expect(scanText(findings.join("\n"))).toEqual([]);
  });

  test("creation: the findings are those of the committed recording, the pull zone's other keys aside", async () => {
    const { result } = await replayOnFake("creation", { issue: false });
    const { findings } = sanitiseCapture(result.capture);
    const recorded = readFileSync(
      join(FIXTURES_DIRECTORY, "creation.findings.txt"),
      "utf-8",
    )
      .trimEnd()
      .split("\n");
    // The fixture keeps no value, so the counts, flags, schemes and equalities of the recording are in the findings
    // and nowhere else: this is what ties the fake's creation to them. A pull zone has some 170 keys and the fake
    // serves the six the commands read; what the recording says of the others (seen null, with a fraction) is the
    // only kind of line allowed to differ, with the four that count the keys.
    const otherKeys = (line: string) =>
      line.startsWith("  GET /pullzone/{id} ");
    expect(
      recorded.filter((line) => !findings.includes(line) && !otherKeys(line)),
    ).toEqual([
      "  creation/pullzone/get: 200, application/json; charset=utf-8, JSON object with 171 keys",
      "  creation/pullzone/get/after-script-delete: 200, application/json; charset=utf-8, JSON object with 171 keys",
      // The two creations answered a fraction of six digits and of seven: the API drops a trailing zero. The fake's clock always prints seven.
      "  POST /compute/script LastModified: zoned with Z, 6 fractional digits | zoned with Z, 7 fractional digits",
      "  creation/pullzone/get/after-script-delete: 9",
      "  creation/pullzone/get: 9",
    ]);
    expect(findings.filter((line) => !recorded.includes(line))).toEqual([
      "  creation/pullzone/get: 200, application/json; charset=utf-8, JSON object with 6 keys",
      "  creation/pullzone/get/after-script-delete: 200, application/json; charset=utf-8, JSON object with 6 keys",
      "  POST /compute/script LastModified: zoned with Z, 7 fractional digits",
    ]);

    // What the recording says of the zone's hostnames, which the fake does serve, is not among the lines let through.
    expect(
      recorded.filter(
        (line) =>
          otherKeys(line) &&
          line.includes("Hostnames") &&
          !findings.includes(line),
      ),
    ).toEqual([]);
    expect(scanText(findings.join("\n"))).toEqual([]);
  });

  test("two fractions of different lengths are one date format; a fraction against none is not", () => {
    // The API drops trailing zeros: one recording holds six digits and seven on the same route.
    expect(sameFraction(7, 7)).toBe(true);
    expect(sameFraction(6, 7)).toBe(true);
    expect(sameFraction(7, 6)).toBe(true);
    expect(sameFraction(1, 7)).toBe(true);
    expect(sameFraction(0, 0)).toBe(true);
    expect(sameFraction(0, 3)).toBe(false);
    expect(sameFraction(3, 0)).toBe(false);
    expect(
      compareValues(
        "2026-03-05T12:00:00.123456Z",
        "2026-03-05T12:00:00.1234567Z",
        "body.LastModified",
      ),
    ).toEqual([]);
    expect(
      compareValues(
        "2026-03-05T12:00:00Z",
        "2026-03-05T12:00:00.1234567Z",
        "body.LastModified",
      ).length,
    ).toBe(1);
    expect(
      compareValues(
        "2026-03-05T12:00:00.123456",
        "2026-03-05T12:00:00.1234567Z",
        "body.LastModified",
      ).length,
    ).toBe(1);
  });

  test("pullzone: the facts about the hostname it added", async () => {
    const { result } = await replayOnFake("pullzone", { issue: true });
    const { findings } = sanitiseCapture(result.capture);
    for (const line of [
      "Session: pullzone, 24 exchanges, certificate issued: yes.",
      "  pullzone/get/with-custom-hostname: the added hostname has 10 keys, ForceSSL false, HasCertificate false, Certificate null, CertificateKey null",
      "  pullzone/get/with-certificate: the added hostname has 10 keys, ForceSSL false, HasCertificate true, Certificate null, CertificateKey null",
      "  the zone has as many hostnames after the session as before: yes",
      "  hostname/add: 204, no content type, empty body",
      "  certificate/issue/success: 200, no content type, empty body",
      "  certificate/issue/failing: 400, application/json; charset=utf-8, JSON object with 3 keys",
    ]) {
      expect(findings).toContain(line);
    }
    expect(scanText(findings.join("\n"))).toEqual([]);
  });
});
