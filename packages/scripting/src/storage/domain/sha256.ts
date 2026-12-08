import { Brand, Option } from "effect";

/** A SHA-256 as storage and this context compare it: 64 hexadecimal characters, in upper case. */
export type Sha256 = string & Brand.Brand<"Sha256">;
const Sha256 = Brand.nominal<Sha256>();

/**
 * A checksum from its text; none for anything that is not 64 hexadecimal
 * characters. **The one place case is folded**: what letter case storage
 * lists a checksum in is not known, so both sides of every comparison go
 * through here.
 */
export const sha256From = (text: string): Option.Option<Sha256> =>
  /^[0-9a-fA-F]{64}$/.test(text)
    ? Option.some(Sha256(text.toUpperCase()))
    : Option.none();
