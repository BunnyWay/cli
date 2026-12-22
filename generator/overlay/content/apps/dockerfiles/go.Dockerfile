FROM golang:{{go}} AS build
WORKDIR /src
COPY {{modules}} ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o /server {{package}}

FROM gcr.io/distroless/static-debian12
COPY --from=build /server /server
ENV PORT={{port}}
EXPOSE {{port}}
CMD ["/server"]
