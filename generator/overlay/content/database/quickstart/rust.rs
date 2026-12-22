use libsql::Builder;

let url = std::env::var("BUNNY_DATABASE_URL").expect("BUNNY_DATABASE_URL must be set");
let token = std::env::var("BUNNY_DATABASE_AUTH_TOKEN").expect("BUNNY_DATABASE_AUTH_TOKEN must be set");

let db = Builder::new_remote(url, token).build().await?;
let conn = db.connect()?;

let mut rows = conn.query("SELECT * FROM users", ()).await?;
