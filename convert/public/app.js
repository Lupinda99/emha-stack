// Startseite (Werkzeug-Kacheln mit Suche) und der Hash-Router, der zu jedem Werkzeug schaltet.
// Die Werkzeuge selbst stehen in tools/*.js, jedes hängt seine render-Funktion an window.

const TOOLS = [
  { id: "media", title: "Bild, Audio & Video umwandeln", desc: "Formate wechseln, verkleinern, zuschneiden, auch HEIC", keywords: "bild foto jpg png webp heic audio mp3 wav video mp4 mov größe verkleinern zuschneiden", group: "Alltag", render: () => window.renderMedia() },
  { id: "images", title: "Bild-Presets & Wasserzeichen", desc: "Für E-Mail/Web/Doku, Wasserzeichen, Favicon-Set, EXIF/GPS entfernen", keywords: "preset wasserzeichen favicon exif gps metadaten logo", group: "Alltag", render: () => window.renderImagePresets() },
  { id: "quick", title: "Schnellwerkzeuge", desc: "Base64, URL-Encode, Hash, Zeitstempel — ohne Upload", keywords: "base64 url encode hash md5 sha1 sha256 zeitstempel unix timestamp datum", group: "Alltag", render: () => window.renderQuickTools() },
  { id: "contacts-3cx", title: "Kontakte für 3CX", desc: "CSV/Excel ins 3CX-Import-Format", keywords: "kontakte telefon 3cx csv excel rufnummer", group: "Kontakte", render: () => window.renderContacts3cx() },
  { id: "contacts", title: "Kontakte umwandeln", desc: "vCard, Outlook/Google-CSV, Excel, LDIF — mit Dubletten-Erkennung", keywords: "kontakte vcard vcf ldif google outlook csv excel adressbuch dublette", group: "Kontakte", render: () => window.renderContactsGeneral() },
  { id: "documents", title: "Dokumente umwandeln", desc: "Word, Excel, PowerPoint, OpenDocument ↔ PDF", keywords: "word excel powerpoint docx xlsx pptx odt ods odp rtf pdf office", group: "Dokumente", render: () => window.renderDocuments() },
  { id: "pdf", title: "PDF-Werkzeuge", desc: "Zusammenführen, teilen, drehen, komprimieren, schützen", keywords: "pdf zusammenführen teilen drehen entfernen komprimieren bilder metadaten passwort schützen", group: "Dokumente", render: () => window.renderPdfTools() },
  { id: "ocr", title: "OCR — Text aus Scans", desc: "Gescannte PDFs/Bilder durchsuchbar machen oder Text extrahieren", keywords: "ocr texterkennung scan durchsuchbar tesseract", group: "Dokumente", render: () => window.renderOcr() },
  { id: "data", title: "Datenformate", desc: "CSV, JSON, Excel, XML, YAML ineinander umwandeln", keywords: "csv json excel xml yaml daten tabelle", group: "Dokumente", render: () => window.renderDataFormats() },
  { id: "certs", title: "Zertifikate", desc: "PEM, PFX/P12, DER — umwandeln und Infos anzeigen", keywords: "zertifikat ssl tls pem pfx p12 der crt cer fingerprint", group: "MSP-Werkzeuge", render: () => window.renderCerts() },
  { id: "msg", title: "Outlook-Nachricht (.msg)", desc: "In .eml und PDF umwandeln, Anhänge als ZIP", keywords: "outlook msg email eml nachricht anhang", group: "MSP-Werkzeuge", render: () => window.renderMsg() },
  { id: "charset", title: "Zeichensatz & Zeilenenden", desc: "ANSI/CP1252/UTF-8, Windows/Unix-Zeilenenden", keywords: "zeichensatz encoding ansi cp1252 utf8 bom zeilenende crlf lf", group: "MSP-Werkzeuge", render: () => window.renderCharset() },
];

function renderHome() {
  let query = "";

  function matches(tool) {
    if (!query) return true;
    const q = query.toLowerCase();
    return tool.title.toLowerCase().includes(q) || tool.desc.toLowerCase().includes(q) || tool.keywords.includes(q);
  }

  function draw() {
    const groups = [...new Set(TOOLS.map((t) => t.group))];
    const visible = TOOLS.filter(matches);
    view.innerHTML = `
      <div class="view-header"><div><h1>Umwandeln</h1><p>Was willst du umwandeln? Alle Werkzeuge laufen lokal im Container — nichts verlässt den Server, Dateien werden nach der Umwandlung automatisch gelöscht.</p></div></div>
      <div class="card">
        <div class="field">
          <label for="tool-search" class="sr-only">Werkzeug suchen</label>
          <input id="tool-search" type="search" placeholder="Werkzeug suchen — z. B. „pdf“, „vcard“, „ocr“" value="${escapeHtml(query)}">
        </div>
      </div>
      ${
        visible.length === 0
          ? `<div class="empty-state"><h2>Nichts gefunden</h2><p>Kein Werkzeug passt zu „${escapeHtml(query)}“. Versuch einen anderen Begriff.</p></div>`
          : groups
              .map((g) => {
                const inGroup = visible.filter((t) => t.group === g);
                if (inGroup.length === 0) return "";
                return `
                <h2 class="tool-group-title">${escapeHtml(g)}</h2>
                <div class="grid-auto" style="--col-min: 260px;">
                  ${inGroup
                    .map(
                      (t) => `
                    <a class="card tool-tile" href="#/${t.id}">
                      <span class="tool-tile-title">${escapeHtml(t.title)}</span>
                      <span class="tool-tile-desc muted">${escapeHtml(t.desc)}</span>
                    </a>`
                    )
                    .join("")}
                </div>`;
              })
              .join("")
      }
    `;
    const searchInput = document.getElementById("tool-search");
    searchInput.addEventListener("input", () => {
      query = searchInput.value;
      const active = document.activeElement === searchInput;
      draw();
      if (active) document.getElementById("tool-search").focus();
    });
  }
  draw();
}

function route() {
  // „#/pdf?tab=protect": der Teil nach „?" gehört dem Reiter im Werkzeug (shared/tablist.js), nicht dem Router.
  const id = location.hash.replace(/^#\/?/, "").split("?")[0];
  const tool = TOOLS.find((t) => t.id === id);
  if (tool) tool.render();
  // Eine Werkzeug-Adresse, die es nicht gibt (Tippfehler, altes Lesezeichen): Hinweis und Rückfall auf die
  // Übersicht (RA-01). Sprungmarken wie „#view“ (Skip-Link) sind keine Werkzeug-Adressen.
  else if (/^#\/./.test(location.hash)) stackShell.unknownRoute({ home: "#/", render: renderHome });
  else renderHome();
}

window.addEventListener("hashchange", route);
route();
