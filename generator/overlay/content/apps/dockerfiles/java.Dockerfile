FROM {{builder}} AS build
WORKDIR /src
COPY . .
RUN {{build}}

FROM eclipse-temurin:{{jdk}}-jre
COPY --from=build /app.jar /app.jar
ENV SERVER_PORT={{port}}
EXPOSE {{port}}
CMD ["java", "-jar", "/app.jar"]
