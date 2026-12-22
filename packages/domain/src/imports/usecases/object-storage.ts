/** S3 (or an S3-compatible endpoint): a bucket's video files, listed and presigned with SigV4; prefixes are folders. */
import { CommandInputError } from "@bunny.net/catalogue";
import { Clock, Effect } from "effect";
import { sha256, webText } from "../../kernel/ports/index.ts";
import { isS3Video, s3Error, s3Object, s3Page, s3Prefix, s3Video } from "../mapping.ts";
import { DEFAULT_URL_TTL, type SourceSpec } from "../model.ts";
import { type Adapter, optional, required, type SourceInput } from "./adapter.ts";
import { call } from "./http.ts";
import { type AwsCredentials, awsEncode, signS3 } from "./signing.ts";

export const s3 = (spec: SourceSpec, input: SourceInput): Effect.Effect<Adapter, CommandInputError> =>
  Effect.gen(function* () {
    const bucket = yield* required(input, "s3Bucket");
    const { auth } = spec;
    if (auth.scheme !== "aws-sigv4") {
      return yield* new CommandInputError({ message: `${spec.label} is declared without SigV4 credentials` });
    }
    const session = optional(input, auth.session);
    const credentials: AwsCredentials = {
      key: yield* required(input, auth.key),
      secret: yield* required(input, auth.secret),
      ...(session ? { session } : {}),
      region: input.awsRegion ?? "us-east-1",
    };
    // A custom endpoint, or a bucket with dots (no certificate covers it as a host), goes path-style.
    const pathStyle = input.s3Endpoint !== undefined || bucket.includes(".");
    const base = input.s3Endpoint
      ? `${input.s3Endpoint.replace(/\/+$/, "")}/${bucket}`
      : pathStyle
        ? `https://s3.${credentials.region}.amazonaws.com/${bucket}`
        : `https://${bucket}.s3.${credentials.region}.amazonaws.com`;
    // Folders are relative to it: `--folder 2024` is `<prefix>2024/`.
    const root = s3Prefix(input.s3Prefix ?? "");
    const hint = "The credentials need s3:ListBucket on the bucket and s3:GetObject on its objects.";
    const includeTs = input.includeTs === true;

    return {
      tagValue: sha256,
      list: (folder) =>
        Effect.gen(function* () {
          const prefix = `${root}${s3Prefix(folder ?? "")}`;
          const keys: Array<{ readonly key: string; readonly size: number }> = [];
          let token: string | undefined;
          do {
            const url = new URL(`${base}/`);
            url.searchParams.set("list-type", "2");
            if (prefix) url.searchParams.set("prefix", prefix);
            if (token) url.searchParams.set("continuation-token", token);
            const signed = yield* signS3(credentials, "GET", url, yield* Clock.currentTimeMillis, { query: false });
            const answer = yield* call("S3", { url: signed.url, headers: signed.headers }, hint).pipe(
              Effect.catchTag("ApiRejected", (error) => {
                const xml = typeof error.reason === "string" ? s3Error(error.reason) : undefined;
                if (error.status === 301 || xml?.code === "AuthorizationHeaderMalformed") {
                  return Effect.fail(
                    new CommandInputError({
                      message: `The S3 bucket ${bucket} isn't in ${credentials.region}`,
                      hint: "Pass its region with --aws-region, or set AWS_REGION.",
                    }),
                  );
                }
                return Effect.fail(
                  xml?.code === "NoSuchBucket"
                    ? new CommandInputError({ message: `There's no S3 bucket ${bucket} in ${credentials.region}` })
                    : error,
                );
              }),
            );
            const page = s3Page(webText(answer));
            keys.push(...page.keys.filter((each) => isS3Video(each.key, includeTs)));
            token = page.next;
          } while (token);
          const videos = keys.map(({ key, size }) => s3Video(bucket, key, root, size));
          const folders = [...new Set(videos.flatMap((video) => (video.folder ? [video.folder] : [])))].map((each) => ({
            id: each,
            name: each,
          }));
          return { folders, videos };
        }),
      download: (video) =>
        Effect.gen(function* () {
          const key = video.id.slice(bucket.length + 1);
          const url = new URL(
            `${base}/${key
              .split("/")
              .map((part) => awsEncode(part))
              .join("/")}`,
          );
          // A key that can read objects but not their headers still imports them, so a refused HEAD says nothing.
          const head = yield* signS3(credentials, "HEAD", url, yield* Clock.currentTimeMillis, { query: false });
          const { archived, ...metadata } = yield* call("S3", { method: "HEAD", ...head }).pipe(
            Effect.map((answer) => s3Object(answer.headers)),
            Effect.catch(() => Effect.succeed(s3Object({}))),
          );
          if (archived) return yield* new CommandInputError({ message: archived });
          const signed = yield* signS3(credentials, "GET", url, yield* Clock.currentTimeMillis, {
            query: true,
            expires: input.urlTtl ?? DEFAULT_URL_TTL,
          });
          return { url: signed.url, title: video.title, ...metadata };
        }),
    } satisfies Adapter;
  });
