import { describe, expect, test } from "bun:test";
import {
  excerptOf,
  isSecretName,
  redactBody,
  redactText,
  withheldNames,
} from "./redact.ts";

const R = "[redacted]";

describe("what a host withholds, in text", () => {
  const withheld = withheldNames(["Code"]);

  test("the value under a withheld name is replaced in JSON text, cut short or not", () => {
    expect(
      redactText('{"Id":1,"Code":"source one","Note":"kept"}', withheld),
    ).toBe(`{"Id":1,"Code":"${R}","Note":"kept"}`);
    expect(redactText('{"Code":"source cut sho', withheld)).toBe(
      `{"Code":"${R}"`,
    );
    expect(excerptOf('{"code":"lower case"}', withheld)).toBe(
      `{"code":"${R}"}`,
    );
  });

  test("a withheld name is an ordinary word in plain text: what a proxy's page or a log line says under it is kept", () => {
    for (const line of [
      "<html><title>Error code: 502</title>",
      "error code: 1020",
      "status code=429 retry-after=30",
      "Code: export default {}",
    ]) {
      expect(redactText(line, withheld)).toBe(line);
      expect(excerptOf(line, withheld)).toBe(line);
    }
    // A secret's name is still redacted there, withheld names or not.
    expect(redactText("error code: 7 token=abc", withheld)).toBe(
      `error code: 7 token=${R}`,
    );
  });

  test("a name that only contains it is kept, and nothing is withheld by default", () => {
    expect(redactText('{"Codec":"kept","ErrorCode":"kept"}', withheld)).toBe(
      '{"Codec":"kept","ErrorCode":"kept"}',
    );
    expect(redactText('{"Code":"printed"}')).toBe('{"Code":"printed"}');
  });
});

describe("redactBody", () => {
  test("replaces what the host withholds too, by whole name without regard to case, and nothing that only contains the name", () => {
    const withheld = withheldNames(["Code"]);
    expect(
      redactBody(
        {
          Code: "source",
          code: ["a"],
          CODE: 0,
          Codec: "kept",
          ErrorCode: 7,
          Nested: { Code: "deep" },
          Empty: { Code: null },
        },
        0,
        withheld,
      ),
    ).toEqual({
      Code: R,
      code: R,
      CODE: R,
      Codec: "kept",
      ErrorCode: 7,
      Nested: { Code: R },
      Empty: { Code: null },
    });
    // With nothing withheld, a body is as it was.
    expect(redactBody({ Code: "source" })).toEqual({ Code: "source" });
  });

  test("replaces the value of a secret-named property, whatever its kind, and keeps the rest", () => {
    expect(
      redactBody({
        Id: 7,
        Name: "seven",
        DeploymentKey: "k",
        AccessKey: ["k1", "k2"],
        ApiKey: { nested: "k" },
        Token: 12345,
        Password: "",
        Secret: null,
        ErrorKey: undefined,
        HasToken: true,
        Certificate: "-----BEGIN CERTIFICATE-----",
        CertificateKey: "k",
        Nested: { Authorization: "Bearer x", Plain: "kept" },
        List: [{ Cookie: "c", Plain: "kept" }],
      }),
    ).toEqual({
      Id: 7,
      Name: "seven",
      DeploymentKey: R,
      AccessKey: R,
      ApiKey: R,
      Token: R,
      Password: R,
      Secret: null,
      ErrorKey: undefined,
      HasToken: true,
      Certificate: R,
      CertificateKey: R,
      Nested: { Authorization: R, Plain: "kept" },
      List: [{ Cookie: R, Plain: "kept" }],
    });
  });

  test("redacts the query string and userinfo of a URL in any string", () => {
    expect(
      redactBody({
        Url: "https://user:pass@example.test/path?signature=abc#frag",
        Note: "see https://example.test/a?token=1 and https://example.test/b",
      }),
    ).toEqual({
      Url: `https://${R}@example.test/path?${R}#frag`,
      Note: `see https://example.test/a?${R} and https://example.test/b`,
    });
  });

  test("redacts a PEM block under any name", () => {
    expect(
      redactBody({
        Body: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----",
      }),
    ).toEqual({ Body: R });
  });

  test("stops at a depth no real body has", () => {
    let deep: unknown = "leaf";
    for (let level = 0; level < 12; level++) deep = { next: deep };
    expect(JSON.stringify(redactBody(deep))).toContain(R);
  });
});

describe("isSecretName", () => {
  test.each([
    "Certificate",
    "CertificateKey",
    "DeploymentKey",
    "AccessKey",
    "api_token",
    "Authorization",
    "Password",
    // A name that ends otherwise is not let through for looking descriptive.
    "CertificateKeyTypeOverride",
    "TypeOfKey",
  ])("%s holds a secret", (name) => {
    expect(isSecretName(name)).toBe(true);
  });

  test.each([
    "CertificateKeyType",
    "CertificateProvisionType",
    "token_type",
    "KEYTYPE",
    "Name",
    "Id",
  ])("%s does not: it says of what sort a secret is, or names none", (name) => {
    expect(isSecretName(name)).toBe(false);
  });

  test("a body keeps the kind of a certificate and loses the certificate", () => {
    expect(
      redactBody({
        Certificate: "pem",
        CertificateKey: "pem",
        CertificateKeyType: 1,
        CertificateProvisionType: 2,
      }),
    ).toEqual({
      Certificate: R,
      CertificateKey: R,
      CertificateKeyType: 1,
      CertificateProvisionType: 2,
    });
  });
});

describe("redactText", () => {
  test.each([
    [
      '{"Id":7,"DeploymentKey":"k","Name":"n"}',
      `{"Id":7,"DeploymentKey":"${R}","Name":"n"}`,
    ],
    ['{"DeploymentKey": "cut sho', `{"DeploymentKey": "${R}"`],
    ['{"Token":12345,"Name":"n"}', `{"Token":"${R}","Name":"n"}`],
    ['{"AccessKey":["k1","k2"],"Name":"n"}', `{"AccessKey":"${R}"`],
    ['{"ApiKey":{"a":"k"},"Name":"n"}', `{"ApiKey":"${R}"`],
    [
      '{"Secret":null,"HasToken":true,"Name":"n"}',
      '{"Secret":null,"HasToken":true,"Name":"n"}',
    ],
    [
      '{"Name":"a \\"quoted\\" Key: value"}',
      // Read as an assignment under a secret's name: more than needed, never less.
      `{"Name":"a \\"quoted\\" Key: ${R}"}`,
    ],
    ['{"Password":"a\\"b","Name":"n"}', `{"Password":"${R}","Name":"n"}`],
    ["plain text with no property", "plain text with no property"],
    ["AccessKey: k1\nName: n", `AccessKey: ${R}\nName: n`],
    ["Authorization: Bearer abc.def", `Authorization: ${R}`],
    ["token=abc&name=n; api_key = k", `token=${R}&name=n; api_key = ${R}`],
    ["status: 200, count=3", "status: 200, count=3"],
    // A secret after another assignment on the same line: the first one's value runs to the end of the line.
    ["Error: AccessKey=k1", `Error: AccessKey=${R}`],
    ["status=500 AccessKey=k1", `status=500 AccessKey=${R}`],
    [
      "Error: failed: Authorization: Bearer k1",
      `Error: failed: Authorization: ${R}`,
    ],
    [
      "note: time 12:30 token=k1, name=n",
      `note: time 12:30 token=${R}, name=n`,
    ],
    ["Error: status=500 count: 3", "Error: status=500 count: 3"],
    // A secret-named assignment inside a URL whose value lies past the URL: the URL pass must not take the name and leave the value.
    ["https://h/p?x=1&AccessKey= k1", `https://h/p?${R} ${R}`],
    ["https://h/p?x=1&AccessKey=Bearer k1", `https://h/p?${R}`],
    ["https://h/p?x=1,Secret: k1", `https://h/p?${R} ${R}`],
    ["https://h/p?x=1&token=abc#k1", `https://h/p?${R}`],
    ["libsql://db.test/?authToken=abc", `libsql://db.test/?${R}`],
    ["postgres://user:pw@db.test/app", `postgres://${R}@db.test/app`],
    [
      "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE----- after",
      `${R} after`,
    ],
    ["-----BEGIN PRIVATE KEY-----\nMIIB cut", R],
  ])("%s", (text, expected) => {
    expect(redactText(text)).toBe(expected);
  });
});

describe("redactText, on a long input", () => {
  const MEGABYTE = 1024 * 1024;

  test.each([
    ["one unbroken run of letters", "a".repeat(MEGABYTE)],
    [
      "one unbroken run that could start a URL or a name anywhere",
      "ab.c-d+".repeat(MEGABYTE / 7),
    ],
    ["a run of quotes", '"'.repeat(MEGABYTE)],
    ["a run of colons and equals signs", ":=".repeat(MEGABYTE / 2)],
    ["many short words", "word ".repeat(MEGABYTE / 5)],
    ["a long value under a secret's name", `Token: ${"x".repeat(MEGABYTE)}`],
    ["many assignments on one line", "k=v ".repeat(MEGABYTE / 4)],
    ["a chain of names", "a=".repeat(MEGABYTE / 2)],
    [
      "many secrets nested in one value",
      `Error: ${"token=a-long-value ".repeat(MEGABYTE / 19)}`,
    ],
    [
      "many secret assignments on one line",
      "token=a-long-value, ".repeat(MEGABYTE / 20),
    ],
  ])("%s, a megabyte, is redacted in well under a second", (_name, text) => {
    const started = performance.now();
    const redacted = redactText(text);
    // Linear work on a megabyte takes milliseconds; a pattern that rescans from every character takes minutes.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(redacted.length).toBeLessThanOrEqual(text.length);
  });

  test("a body holding a megabyte in one string is redacted in well under a second", () => {
    const started = performance.now();
    redactBody({ Code: "x".repeat(MEGABYTE), Name: "n" });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("excerptOf", () => {
  test("is one line of at most 200 characters of the body and an ellipsis", () => {
    const excerpt = excerptOf(`<html>\n\t<body>${"x".repeat(400)}`);
    expect(excerpt.startsWith("<html> <body>xxx")).toBe(true);
    expect(excerpt.endsWith("x…")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(201);
  });

  test("holds no control character: an escape sequence in a body does not reach the terminal", () => {
    expect(excerptOf("a\u001b[31mred\u0007\u0000b\u009b")).toBe("a [31mred b");
    // Text-direction and zero-width marks can make a line read as something it is not.
    expect(excerptOf("safe\u202egnp.exe\u200b\u2066!")).toBe("safe gnp.exe !");
  });

  test("redacts before it is shown", () => {
    expect(excerptOf('{"DeploymentKey":"k"}')).toBe(`{"DeploymentKey":"${R}"}`);
  });
});
