FROM rust:1-bookworm AS build
WORKDIR /src
COPY . .
RUN cargo build --release{{locked}}

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/{{binary}} /usr/local/bin/server
ENV PORT={{port}}
EXPOSE {{port}}
CMD ["server"]
