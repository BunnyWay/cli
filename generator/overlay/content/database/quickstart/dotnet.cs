var db = new AppDb(
    Environment.GetEnvironmentVariable("BUNNY_DATABASE_URL"),
    Environment.GetEnvironmentVariable("BUNNY_DATABASE_AUTH_TOKEN")
);

await db.ApplyMigrationsAsync();

var users = await db.Users.ToListAsync();
