FROM {{base}}
WORKDIR /app
COPY . .
RUN {{corepack}}{{install}}
{{#build}}RUN {{manager}} run build
ENV NODE_ENV=production PORT={{port}}
EXPOSE {{port}}
CMD {{start}}
