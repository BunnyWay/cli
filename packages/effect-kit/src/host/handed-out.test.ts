import { describe, expect, test } from "bun:test";
import { handedOut } from "./handed-out.ts";

describe("handedOut", () => {
  interface Ticket {
    readonly path: string;
  }

  test("what was remembered is answered for the object itself", () => {
    const registry = handedOut<Ticket, string>();
    const ticket = registry.remember({ path: "/a" }, "/a");
    expect(registry.known(ticket)).toBe("/a");
  });

  test("remember answers the same object it was given", () => {
    const registry = handedOut<Ticket, string>();
    const ticket = { path: "/a" };
    expect(registry.remember(ticket, "/a")).toBe(ticket);
  });

  test("a field changed after the object was handed out changes nothing of what is known", () => {
    const registry = handedOut<Ticket, string>();
    // Not frozen, on purpose: the registry alone must hold. `Object.assign` passes the compiler against `readonly`.
    const ticket = registry.remember({ path: "/a" }, "/a");
    Object.assign(ticket, { path: "/elsewhere" });
    expect(ticket.path).toBe("/elsewhere");
    expect(registry.known(ticket)).toBe("/a");
  });

  test.each([
    ["a spread copy", (ticket: Ticket) => ({ ...ticket })],
    [
      "a literal with the same fields",
      (ticket: Ticket) => ({ path: ticket.path }),
    ],
    ["a structured clone", (ticket: Ticket) => structuredClone(ticket)],
    [
      "an object made from it",
      (ticket: Ticket) => Object.create(ticket) as Ticket,
    ],
  ])("%s is not known", (_name, forge) => {
    const registry = handedOut<Ticket, string>();
    const ticket = registry.remember({ path: "/a" }, "/a");
    expect(() => registry.known(forge(ticket))).toThrow();
  });

  test("another registry's object is not known", () => {
    const one = handedOut<Ticket, string>();
    const other = handedOut<Ticket, string>();
    const ticket = one.remember({ path: "/a" }, "/a");
    expect(() => other.known(ticket)).toThrow();
  });

  test("a value that is known may be undefined: it is still told from an unknown object", () => {
    const registry = handedOut<Ticket, undefined>();
    const ticket = registry.remember({ path: "/a" }, undefined);
    expect(registry.known(ticket)).toBeUndefined();
  });
});
