import { describe, expect, test } from "bun:test";
import {
  formatBytes,
  formatDuration,
  formatKeyValue,
  formatTable,
  formatTimeAgo,
  maskSecret,
  redactUrl,
} from "./format.ts";

describe("formatTable", () => {
  const headers = ["ID", "Name"];
  const rows = [
    ["1", "Alice"],
    ["2", "Bob"],
  ];

  test("csv format", () => {
    const result = formatTable(headers, rows, "csv");
    const lines = result.split("\n");
    expect(lines[0]).toBe("ID,Name");
    expect(lines[1]).toBe("1,Alice");
    expect(lines[2]).toBe("2,Bob");
    expect(lines.length).toBe(3);
  });

  test("csv escapes commas, quotes, and newlines", () => {
    const result = formatTable(
      ["Col"],
      [["a,b"], ['say "hi"'], ["x\ny"]],
      "csv",
    );
    expect(result).toBe('Col\n"a,b"\n"say ""hi"""\n"x\ny"');
  });

  test("markdown format", () => {
    const result = formatTable(headers, rows, "markdown");
    const lines = result.split("\n");
    expect(lines[0]).toBe("| ID | Name |");
    expect(lines[1]).toBe("| --- | --- |");
    expect(lines[2]).toBe("| 1 | Alice |");
    expect(lines[3]).toBe("| 2 | Bob |");
    expect(lines.length).toBe(4);
  });

  test("markdown escapes pipe characters", () => {
    const result = formatTable(["Col"], [["a|b"]], "markdown");
    const lines = result.split("\n");
    expect(lines[2]).toBe("| a\\|b |");
  });

  // An escaped backslash must not consume the escape in front of the pipe.
  test("markdown escapes backslashes before pipe characters", () => {
    const result = formatTable(["Col"], [["a\\|b"]], "markdown");
    const lines = result.split("\n");
    expect(lines[2]).toBe("| a\\\\\\|b |");
  });

  test("table format produces bordered table", () => {
    const result = formatTable(headers, rows, "table");
    expect(result).toContain("ID");
    expect(result).toContain("Name");
    expect(result).toContain("Alice");
    expect(result).toContain("─");
  });

  test("text format produces borderless table", () => {
    const result = formatTable(headers, rows, "text");
    expect(result).toContain("Alice");
    expect(result).toContain("Bob");
    // Should not have box-drawing border characters
    expect(result).not.toContain("─");
  });

  test("empty rows", () => {
    const result = formatTable(headers, [], "csv");
    expect(result).toBe("ID,Name");
  });
});

describe("formatKeyValue", () => {
  const entries = [
    { key: "Name", value: "Alice" },
    { key: "Role", value: "Admin" },
  ];

  test("csv format renders as Key,Value table", () => {
    const result = formatKeyValue(entries, "csv");
    const lines = result.split("\n");
    expect(lines[0]).toBe("Key,Value");
    expect(lines[1]).toBe("Name,Alice");
    expect(lines[2]).toBe("Role,Admin");
  });

  test("markdown format renders as pipe table", () => {
    const result = formatKeyValue(entries, "markdown");
    const lines = result.split("\n");
    expect(lines[0]).toBe("| Key | Value |");
    expect(lines[1]).toBe("| --- | --- |");
    expect(lines[2]).toBe("| Name | Alice |");
    expect(lines[3]).toBe("| Role | Admin |");
  });

  test("table format includes headers and values", () => {
    const result = formatKeyValue(entries, "table");
    expect(result).toContain("Key");
    expect(result).toContain("Value");
    expect(result).toContain("Alice");
  });

  test("text format includes values", () => {
    const result = formatKeyValue(entries, "text");
    expect(result).toContain("Alice");
    expect(result).toContain("Admin");
  });

  test("empty entries", () => {
    const result = formatKeyValue([], "csv");
    expect(result).toBe("Key,Value");
  });
});

describe("formatBytes", () => {
  test("returns 0 B for zero", () => {
    expect(formatBytes(0)).toBe("0 B");
  });

  test("divides by 1000 to match the SI labels", () => {
    expect(formatBytes(1000)).toBe("1.0 KB");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1_000_000)).toBe("1.0 MB");
    expect(formatBytes(1_500_000_000)).toBe("1.5 GB");
  });
});

describe("maskSecret", () => {
  test("keeps the last 4 chars for a long secret", () => {
    expect(maskSecret("abcdef1234567890wxyz")).toBe("••••••••••••••••wxyz");
  });

  test("keeps the last 4 chars once the secret is longer than 8", () => {
    expect(maskSecret("abcdef123")).toBe("•••••f123");
  });

  test("fully masks short secrets so the tail can't expose half or more", () => {
    expect(maskSecret("short")).toBe("••••••••");
    expect(maskSecret("12345678")).toBe("••••••••");
    expect(maskSecret("ab")).toBe("••••••••");
  });
});

test("formatDuration adds hours only past an hour and dashes a nonsense length", () => {
  expect(formatDuration(65)).toBe("1:05");
  expect(formatDuration(3725)).toBe("1:02:05");
  expect(formatDuration(Number.NaN)).toBe("-");
});

test("formatTimeAgo uses the largest whole unit", () => {
  const now = Date.parse("2026-01-04T00:00:00Z");
  expect(formatTimeAgo("2026-01-01T00:00:00Z", now)).toBe("3d ago");
  expect(formatTimeAgo("2026-01-03T18:30:00Z", now)).toBe("5h ago");
  expect(formatTimeAgo("2026-01-03T23:59:30Z", now)).toBe("just now");
});

describe("redactUrl", () => {
  test("masks the query string", () => {
    expect(redactUrl("https://ads.example.com/vast?token=abc&id=1")).toBe(
      "https://ads.example.com/vast?•••",
    );
  });

  test("masks userinfo", () => {
    expect(redactUrl("https://user:pass@hooks.example.com/bunny")).toBe(
      "https://•••@hooks.example.com/bunny",
    );
  });

  test("leaves a URL without credentials as it was", () => {
    expect(redactUrl("https://hooks.example.com/bunny#frag")).toBe(
      "https://hooks.example.com/bunny#frag",
    );
  });

  test("returns a value that is not a URL unchanged", () => {
    expect(redactUrl("not a url")).toBe("not a url");
  });
});
