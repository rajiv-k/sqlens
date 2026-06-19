# SQLens

SQL to ER diagram generator. Runs entirely in the browser.

## Features

- Paste SQL `CREATE TABLE` statements, get ER diagrams
- Crow's foot notation (1:N relationships)
- Click table to highlight connections
- Drag tables to rearrange
- Pan & zoom
- Minimap navigation
- Export as SVG or PNG
- Dark/light theme
- Upload `.sql` files

## Usage

1. Open https://rajiv-k.github.io/sqlens
2. Paste your SQL or upload a file
3. Click **Render**

## Supported SQL

Works with SQLite, MySQL, and PostgreSQL `CREATE TABLE` syntax. Parses:
- Column definitions with types
- `PRIMARY KEY` (inline or table-level)
- `FOREIGN KEY` / `REFERENCES`
- `NOT NULL`, `UNIQUE`

## Local Development

```bash
# Serve with any static server
npx serve .
# or
python -m http.server 8080
```

## License

MIT
