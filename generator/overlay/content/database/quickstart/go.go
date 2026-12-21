package main

import (
	"database/sql"
	"fmt"
	"os"

	_ "github.com/tursodatabase/libsql-client-go/libsql"
)

func main() {
	url := fmt.Sprintf("%s?authToken=%s", os.Getenv("BUNNY_DATABASE_URL"), os.Getenv("BUNNY_DATABASE_AUTH_TOKEN"))

	db, err := sql.Open("libsql", url)
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to open the database: %s", err)
		os.Exit(1)
	}
	defer db.Close()
}
