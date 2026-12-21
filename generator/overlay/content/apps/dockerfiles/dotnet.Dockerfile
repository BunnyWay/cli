FROM mcr.microsoft.com/dotnet/sdk:{{runtime}} AS build
WORKDIR /src
COPY . .
RUN dotnet restore {{project}}.csproj
RUN dotnet publish {{project}}.csproj -c Release -o /out --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:{{runtime}}
WORKDIR /app
COPY --from=build /out ./
ENV ASPNETCORE_URLS=http://+:{{port}}
EXPOSE {{port}}
CMD ["dotnet", "{{assembly}}.dll"]
