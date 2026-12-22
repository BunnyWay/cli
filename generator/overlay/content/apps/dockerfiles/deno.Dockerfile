FROM denoland/deno:2
WORKDIR /app
COPY . .
RUN deno cache {{entry}}
ENV PORT={{port}}
EXPOSE {{port}}
CMD ["deno", "run", "--allow-all", "{{entry}}"]
