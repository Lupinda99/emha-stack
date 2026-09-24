// --- Anhänge: Liste, Hochladen, Löschen ---------------------------------------------------------
// Ein Baustein für alle Stellen (Runde 3, Spec §4.2): seit Aufgabe 4 hängen Dateien nicht mehr nur
// an Schränken und Rack-Geräten, sondern an jedem Datensatztyp (Geräte, Benutzer, Zugänge, Lizenzen,
// VLANs), an Dokumenten und an Assets. Die Mechanik stand bis dahin als `loadAttachments`/
// `uploadAttachment` in app.js und wäre sonst an acht Stellen dieselbe — sie ist hierher gezogen,
// app.js ruft für die Schrank- und Gerätedialoge genau diese Funktion auf.
//
// Der Unterschied zur alten Kachelansicht: es ist eine LISTE mit Name, Größe und Datum. Ein Foto
// bringt seine Vorschau als kleines Bild in der Zeile mit — die Kacheln allein zeigten weder, wie
// groß eine Datei ist, noch wann sie hochgeladen wurde, und bei PDFs war der Name in eine 90 px
// hohe Kachel gequetscht.
//
// Benutzt aus app.js: `api`, `escapeHtml`, `loadingTextHtml`, `FILE_ICON`. Geladen wird die Datei
// nach app.js; aufgerufen wird hier nichts beim Laden.

// Ohne Filter als Vorgabe: an einer Lizenz hängt eine Rechnung als PDF, an einem Zugang aber auch
// mal eine .csv, ein .txt oder ein Exportarchiv — ein auf Bilder und PDF verengtes Auswahlfeld hat
// diese Dateien im Dialog schlicht unsichtbar gemacht. Wo wirklich nur ein Foto gemeint ist
// (Schrank- und Rack-Gerätefotos), gibt der Aufrufer `accept` selbst mit. Was der Server annimmt,
// entscheidet ohnehin der Server.
const ATTACHMENT_ACCEPT_PHOTOS = "image/*,.pdf";
const ATTACHMENT_ACCEPT_DEFAULT = "";
// Laufende Nummer je Einhängung: auf einer Seite können mehrere Anhang-Abschnitte gleichzeitig
// stehen (Dokumentansicht + Dialog), und jeder braucht eigene ids für label/for und aria-describedby.
let attachmentMountSeq = 0;

// „1,4 MB" statt „1468006" — dieselbe deutsche Schreibweise wie überall sonst in doku (Komma als
// Dezimaltrennzeichen). Unter 1 KB wird die Zahl nicht gerundet, sonst stünde bei jeder kleinen
// Textdatei „0,0 KB".
function formatAttachmentSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} Bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(".", ",")} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

function attachmentDateText(value) {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("de-DE");
}

// el: Zielelement (wird komplett ersetzt). Optionen:
//   urlPrefix  Segment der API, genau wie im Router: "racks", "devices", "general-devices",
//              "users", "access-credentials", "licenses", "vlans", "documents", "assets"
//   id         Kennung des Datensatzes
//   canWrite   Hochladen und Löschen anbieten (der Server prüft es ohnehin selbst)
//   accept     Dateifilter des Auswahlfelds (Vorgabe: keiner; ATTACHMENT_ACCEPT_PHOTOS für Fotos)
//   emptyText  Text, wenn noch nichts dranhängt
// Gibt `{ reload }` zurück, damit ein Aufrufer die Liste nach einer eigenen Änderung erneuern kann.
function mountAttachments(el, options) {
  if (!el) return null;
  const opts = options || {};
  const urlPrefix = opts.urlPrefix;
  const entityId = opts.id;
  const canWrite = !!opts.canWrite;
  // Leer heißt „kein Filter": das `accept`-Attribut wird dann gar nicht erst gesetzt.
  const accept = typeof opts.accept === "string" ? opts.accept : ATTACHMENT_ACCEPT_DEFAULT;
  const emptyText = opts.emptyText || "Noch keine Dateien.";
  const uid = `att-${++attachmentMountSeq}`;

  el.classList.add("attachments");
  el.innerHTML = `
    <div id="${uid}-list">${loadingTextHtml("Lädt Anhänge...")}</div>
    <p class="attachments-status" id="${uid}-status" role="status"></p>
    ${
      canWrite
        ? `<input type="file" id="${uid}-file"${accept ? ` accept="${escapeHtml(accept)}"` : ""} hidden>
           <button type="button" class="btn btn-ghost btn-sm attachments-add" id="${uid}-add">Datei hinzufügen</button>`
        : ""
    }`;

  const listEl = document.getElementById(`${uid}-list`);
  const statusEl = document.getElementById(`${uid}-status`);
  const fileInput = document.getElementById(`${uid}-file`);
  const addBtn = document.getElementById(`${uid}-add`);
  let busy = false;

  // Zustand immer als Wort, nie nur als Farbe (Hausregel): „Lädt hoch...", „… hinzugefügt.",
  // „… gelöscht." oder der Fehlertext des Servers. `.field-error` blendet sich bei leerem Inhalt
  // selbst aus, deshalb wird zum Zurücksetzen textContent geleert, nicht ein Leerzeichen gesetzt.
  function setStatus(text, isError) {
    statusEl.textContent = text || "";
    statusEl.className = `attachments-status ${isError ? "field-error" : "muted"}`;
  }

  function setBusy(state) {
    busy = state;
    if (addBtn) {
      addBtn.disabled = state;
      addBtn.textContent = state ? "Lädt hoch..." : "Datei hinzufügen";
    }
  }

  function itemHtml(a) {
    const name = a.original_name || "(ohne Namen)";
    const isImage = (a.mime_type || "").startsWith("image/");
    const meta = [formatAttachmentSize(a.size_bytes), attachmentDateText(a.created_at), a.created_by || ""]
      .filter(Boolean)
      .join(" · ");
    return `
      <li class="attachment-item" data-id="${a.id}">
        <a class="attachment-name" href="/api/attachments/${a.id}/download" target="_blank" rel="noopener">
          ${
            isImage
              ? `<img src="/api/attachments/${a.id}/download" alt="" class="attachment-thumb" loading="lazy">`
              : `<span class="attachment-icon" aria-hidden="true">${FILE_ICON}</span>`
          }
          <span class="attachment-label">${escapeHtml(name)}</span>
        </a>
        <span class="attachment-meta muted">${escapeHtml(meta)}</span>
        ${
          canWrite
            ? `<button type="button" class="btn-icon attachment-delete" data-id="${a.id}" data-name="${escapeHtml(
                name
              )}" aria-label="Anhang ${escapeHtml(name)} löschen" title="Löschen"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>`
            : ""
        }
      </li>`;
  }

  async function reload() {
    let items;
    try {
      ({ items } = await api(`/api/${urlPrefix}/${entityId}/attachments`));
    } catch (err) {
      // Die Liste ist ein Abschnitt in einer größeren Ansicht — ein Fehler beim Nachladen darf sie
      // nicht mitnehmen, sondern sagt an Ort und Stelle, was los ist.
      listEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || "Anhänge konnten nicht geladen werden.")}</p>`;
      return;
    }
    if (!items || items.length === 0) {
      listEl.innerHTML = `<p class="muted">${escapeHtml(emptyText)}</p>`;
      return;
    }
    listEl.innerHTML = `<ul class="attachment-list">${items.map(itemHtml).join("")}</ul>`;
    listEl.querySelectorAll(".attachment-delete").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (busy) return;
        const name = btn.dataset.name || "";
        // Dieselbe Rückfrage wie bei jedem anderen Löschen in doku (Schrank, Gerät, WLAN, Vorlage):
        // ein Anhang landet in KEINEM Papierkorb — die Datei ist danach wirklich weg.
        if (!await stackDialog.confirm(`Anhang „${name}" wirklich löschen? Die Datei lässt sich nicht wiederherstellen.`)) return;
        setBusy(true);
        try {
          await api(`/api/attachments/${btn.dataset.id}`, { method: "DELETE" });
          setStatus(`„${name}" gelöscht.`, false);
          await reload();
        } catch (err) {
          setStatus(err.message || "Löschen fehlgeschlagen.", true);
        } finally {
          setBusy(false);
        }
      });
    });
  }

  if (addBtn && fileInput) {
    addBtn.addEventListener("click", () => {
      if (!busy) fileInput.click();
    });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      // Zurücksetzen vor dem Hochladen: sonst löst dieselbe Datei beim zweiten Mal kein `change` aus.
      fileInput.value = "";
      if (!file) return;
      setBusy(true);
      setStatus(`„${file.name}" wird hochgeladen...`, false);
      try {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch(`/api/${urlPrefix}/${entityId}/attachments`, { method: "POST", body: fd });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || `Hochladen fehlgeschlagen (${res.status})`);
        }
        setStatus(`„${file.name}" hinzugefügt.`, false);
        await reload();
      } catch (err) {
        setStatus(err.message || "Hochladen fehlgeschlagen.", true);
      } finally {
        setBusy(false);
      }
    });
  }

  reload();
  return { reload };
}
