/**
 * Whether two types are the same one: `true` or `false`. Equality, and not
 * assignability both ways: a property that is optional on both sides passes
 * that when one side gains, loses or renames it. Written as a line,
 * `true satisfies Same<A, B>;`, it holds one type to another, and the line
 * fails to compile when they part.
 */
export type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

// Equality, held: `{ a?: 1 }` and `{}` are each assignable to the other, and are not the same type. A definition by assignability both ways fails to compile here.
false satisfies Same<{ a?: 1 }, {}>;
true satisfies Same<{ a?: 1 }, { a?: 1 }>;
