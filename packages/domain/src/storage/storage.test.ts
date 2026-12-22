/**
 * `storage connection`, over the in-memory `Api` adapter: the password only
 * when it's asked for, and S3 only on a zone made with it.
 */
import { apiInMemory } from "@bunny.net/catalogue";
import { Effect, Option, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { CLIENT_FORMATS } from "../../../../generator/overlay/storage.ts";
import { StorageZoneId } from "../kernel/ids.ts";
import { ConnectionArgs, readConnection, StorageConnection } from "./index.ts";

const zone = {
  Id: 5,
  Name: "assets",
  Region: "DE",
  StorageHostname: "storage.bunnycdn.com",
  Password: "rw-secret",
  ReadOnlyPassword: "ro-secret",
  StorageZoneType: 0,
};

/** The formats exactly as the overlay hands them to the handler. */
const args = Schema.decodeUnknownSync(ConnectionArgs)({
  formats: CLIENT_FORMATS,
  sdkRegions: { de: "Falkenstein" },
});

const connect = (
  input: { showPassword: boolean; readOnly: boolean; format?: "env" | "rclone" | "aws" | "s3cmd" | "sdk" },
  value: unknown = zone,
) =>
  Effect.runPromise(
    readConnection(Schema.decodeUnknownSync(StorageZoneId)(5), input, args).pipe(
      Effect.flatMap((connection) => Schema.encodeEffect(StorageConnection)(connection)),
      Effect.provide(apiInMemory({ "storage.zones.get 5": { value } })),
    ),
  );

describe("storage connection", () => {
  test("leaves the password out unless it's asked for", async () => {
    expect(await connect({ showPassword: false, readOnly: false })).toEqual({
      id: 5,
      hostname: "storage.bunnycdn.com",
      baseUrl: "https://storage.bunnycdn.com/assets/",
      username: "assets",
      region: "de",
      readOnly: false,
      password: null,
      s3Endpoint: null,
    });
    expect(await connect({ showPassword: true, readOnly: false })).toMatchObject({ password: "rw-secret" });
    expect(await connect({ showPassword: true, readOnly: true })).toMatchObject({
      readOnly: true,
      password: "ro-secret",
    });
  });

  test("gives the S3 endpoint for a zone made with S3", async () => {
    const s3 = await connect({ showPassword: false, readOnly: false }, { ...zone, StorageZoneType: 1 });
    expect(s3.s3Endpoint).toBe("https://de-s3.storage.bunnycdn.com");
    expect(Option.isOption(s3.s3Endpoint)).toBe(false);
  });
});

describe("storage connection --format", () => {
  const s3Zone = { ...zone, StorageZoneType: 1 };
  const configOf = async (format: "env" | "rclone" | "aws" | "s3cmd" | "sdk", value: unknown = s3Zone) =>
    (await connect({ showPassword: false, readOnly: false, format }, value)).config;

  test("renders each S3 client's config, password included without --show-password", async () => {
    expect(await configOf("rclone")).toBe(
      [
        "[assets]",
        "type = s3",
        "provider = Other",
        "access_key_id = assets",
        "secret_access_key = rw-secret",
        "endpoint = https://de-s3.storage.bunnycdn.com",
        "region = de",
      ].join("\n"),
    );
    expect(await configOf("aws")).toContain("aws_secret_access_key = rw-secret");
    expect(await configOf("s3cmd")).toContain("host_base = de-s3.storage.bunnycdn.com");
    expect(await connect({ showPassword: false, readOnly: false, format: "aws" }, s3Zone)).toMatchObject({
      format: "aws",
      password: "rw-secret",
    });
  });

  test("quotes env values for eval, a quote inside included", async () => {
    const config = await configOf("env", { ...s3Zone, Password: "it's" });
    expect(config).toContain("AWS_SECRET_ACCESS_KEY='it'\\''s'");
    expect(config).toContain("AWS_ENDPOINT_URL='https://de-s3.storage.bunnycdn.com'");
  });

  test("the read-only password with --read-only", async () => {
    const config = (await connect({ showPassword: false, readOnly: true, format: "rclone" }, s3Zone)).config;
    expect(config).toContain("secret_access_key = ro-secret");
  });

  test("the SDK snippet names the region's enum member, and works without S3", async () => {
    const config = await configOf("sdk", zone);
    expect(config).toContain("const region = BunnyStorageSDK.regions.StorageRegion.Falkenstein;");
    expect(config).toContain("process.env.BUNNY_STORAGE_PASSWORD");
    expect(config).not.toContain("rw-secret");
  });

  test("an S3 client on a zone made without S3 says why and what to use instead", async () => {
    await expect(configOf("rclone", zone)).rejects.toThrow(/made without S3.*Try --format sdk/);
  });
});
