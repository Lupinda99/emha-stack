# Branding

Dieses Verzeichnis ist das Marken-Overlay einer Installation. Der `shared`-Container liefert es
unter `/shared/branding/…` aus; jede App-Seite lädt es relativ zur eigenen Domain. Es liegt
innerhalb von `shared/`, weil der Container `shared/` als Ganzes schreibgeschützt mountet.

| Datei         | Zweck                                                                   |
|---------------|-------------------------------------------------------------------------|
| `favicon.svg` | Icon im Browser-Tab (SVG, quadratisch).                                 |
| `logo.svg`    | Wort-/Bildmarke für Anmeldeseite und Dokumente.                          |
| `brand.css`   | Überschreibt Design-Variablen aus `shared/tokens.css` (Akzentfarbe usw.). |

Name, Kurzform und Domain stehen **nicht** hier, sondern in `.env`:

```
DOMAIN=kunde.de
BRAND_NAME=Kunde Tools
BRAND_WORDMARK=kunde
BRAND_TAGLINE=Interne Werkzeuge
```

Nach einer Änderung an `.env`: `docker compose up -d` (die Werte werden in die Container gereicht).
Dateien hier wirken sofort (Bind-Mount, 5 Minuten Browser-Cache).
