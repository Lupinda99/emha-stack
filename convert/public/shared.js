// Bausteine, die jedes Werkzeug unten braucht — eine Kopie statt zwölf.
const view = document.getElementById("view");
// Ladewort der Startansicht (statisch im HTML leer, das Wort kommt aus der gemeinsamen Konstante).
const bootLoading = document.getElementById("boot-loading");
if (bootLoading) bootLoading.textContent = stackText.LOADING;

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    throw new Error(friendlyFetchError(e));
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw friendlyFetchError.httpError(res, data);
  }
  return res;
}

// Uploads a file (or several under the same field name) with extra form fields and returns the
// response — used by almost every tool below for its "convert" call.
async function apiUpload(path, { file, files, fields } = {}) {
  const fd = new FormData();
  if (file) fd.append("file", file);
  if (files) files.forEach((f) => fd.append("files", f));
  if (fields) for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null && v !== "") fd.append(k, v);
  return api(path, { method: "POST", body: fd });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Antwort lesen: Datei samt Namen aus Content-Disposition (oder dem Ersatznamen).
async function readDownload(res, fallbackName) {
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  const filename = match ? decodeURIComponent(match[1]) : fallbackName;
  return { blob: await res.blob(), filename };
}

// Datei sofort laden (wie bisher) und zurückgeben, damit das Ergebnis sie nochmal anbieten kann (WZ-02).
async function downloadResponse(res, fallbackName) {
  const file = await readDownload(res, fallbackName);
  downloadBlob(file.blob, file.filename);
  return file;
}

// Ergebnisbereich (WZ-02, shared/tokens.css „Werkzeug-Muster“): Kopf mit Titel + Dateiname/Zähler links, Aktionen
// (Herunterladen/Kopieren) immer rechts, darunter der Körper. `actions`/`body` sind fertiges HTML.
function toolResultHtml({ sub = "", actions = "", body = "", id = "" } = {}) {
  return `
    <section class="tool-result"${id ? ` id="${id}"` : ""}>
      <div class="tool-result-head">
        <div class="tool-result-title"><h2>Ergebnis</h2>${sub ? `<span class="tool-result-sub" role="status">${escapeHtml(sub)}</span>` : ""}</div>
        ${actions ? `<div class="tool-result-actions">${actions}</div>` : ""}
      </div>
      <div class="tool-result-body">${body}</div>
    </section>`;
}

// Ergebnis einer Umwandlung, die eine Datei liefert: Herunterladen ist die Hauptaktion (lädt dieselbe Datei erneut),
// der Körper nennt Datei und Größe. Bruch mit nur einer Datei, ein ZIP ist ebenfalls eine Datei.
function fileResultHtml(file, { extraBody = "" } = {}) {
  return toolResultHtml({
    sub: "✓ Umgewandelt und heruntergeladen",
    actions: `<button type="button" class="btn btn-primary" data-result-download>Herunterladen</button>`,
    body: `${extraBody}<ul class="tool-files"><li class="tool-file"><span class="tool-file-name">${escapeHtml(file.filename)}</span><span class="tool-file-meta">${formatBytes(file.blob.size)}</span></li></ul>`,
  });
}

function wireFileResult(scope, file) {
  const btn = scope.querySelector("[data-result-download]");
  if (btn) btn.addEventListener("click", () => downloadBlob(file.blob, file.filename));
}

// Ergebnis in einen Bereich (Reiter-Panel) setzen: Ergebnis + „weitere Datei“ als ruhiger Zweitknopf.
function showFileResult(host, file, { againLabel = "Weitere Datei umwandeln", onAgain, extraBody = "" } = {}) {
  host.innerHTML = `${fileResultHtml(file, { extraBody })}<div class="cluster mt-4"><button type="button" class="btn btn-ghost" data-result-again>${escapeHtml(againLabel)}</button></div>`;
  wireFileResult(host, file);
  host.querySelector("[data-result-again]").addEventListener("click", onAgain);
  host.querySelector(".tool-result").scrollIntoView({ block: "nearest" });
}

// Ganze Ansicht eines Einzelwerkzeugs nach der Umwandlung: Kopf (Werkzeugname bleibt H1) + Ergebnis.
function renderFileResultView(titleHtml, introHtml, file, opts = {}) {
  view.innerHTML = `${toolHeader(titleHtml, introHtml, { viewTitle: opts.viewTitle })}<div class="card" id="result-host"></div>`;
  showFileResult(document.getElementById("result-host"), file, opts);
}

function renderBusy(message) {
  view.innerHTML = `<div class="card"><p class="muted">${escapeHtml(message)}</p></div>`;
}

// Rebuilds a sub-panel's idle form after a failed request and shows what went wrong above it —
// used by every "upload, then submit" panel in the multi-operation tools (pdf.js, certs.js,
// images.js) so an error never gets silently swallowed by a fresh re-render.
function resetPanelWithError(panel, renderFn, err) {
  renderFn(panel);
  panel.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err && err.message ? err.message : String(err))}</p>`);
}

// Seitenkopf für jede Werkzeugansicht (Bauregel 5, WZ-09): Rückweg als Brotkrume (.crumb wie in go), H1 = der
// Werkzeugname (nie der Dateiname — der gehört in den Ergebniskopf bzw. die Einleitung) und EIN Satz darunter.
// Gehört ÜBER die erste Karte, nie in sie hinein. `titleHtml`/`introHtml` sind fertiges HTML (escapeHtml liegt beim
// Aufrufer). `viewTitle` (Klartext) unterscheidet den Tab-Titel eines Unterreiters („PDF-Werkzeuge · Teilen“).
function toolHeader(titleHtml, introHtml = "", { viewTitle = "" } = {}) {
  const vt = viewTitle ? ` data-view-title="${escapeHtml(viewTitle)}"` : "";
  const app = window.stack && stack.appName ? stack.appName("convert") : "Umwandeln";
  return `<div class="view-header"><div><div class="crumb"><a href="#/">${escapeHtml(app)}</a></div><h1${vt}>${titleHtml}</h1>${introHtml ? `<p class="muted">${introHtml}</p>` : ""}</div></div>`;
}

// Eine Wahl aus wenigen Werten (Zielformat, Ausgabeart): Filter-Pillen mit aria-pressed. Die Wahl trägt zusätzlich ein
// „✓“ vor dem Wort — nie nur Farbe — und konkurriert nicht mit dem einen Hauptknopf der Ansicht (vorher waren
// gewählter Zielknopf UND „Umwandeln“ beide .btn-primary). `attr` ist der data-Name, den die Handler lesen.
function choiceChipsHtml(items, selected, { attr = "data-target", label = "Zielformat", cls = "target-btn" } = {}) {
  return `<div class="chips target-grid" role="group" aria-label="${escapeHtml(label)}">${items
    .map((it) => {
      const on = it.id === selected;
      return `<button type="button" class="chip ${cls}" ${attr}="${escapeHtml(it.id)}" aria-pressed="${on}">${on ? "✓ " : ""}${escapeHtml(it.label)}</button>`;
    })
    .join("")}</div>`;
}

// Standard dropzone wiring shared by every file-based tool: one visible drop target, one hidden
// file input, drag-over styling, and a single onFiles(fileList) callback.
function wireDropzone(dropzoneEl, inputEl, onFiles) {
  inputEl.addEventListener("change", () => onFiles(inputEl.files));
  ["dragover", "dragenter"].forEach((evt) =>
    dropzoneEl.addEventListener(evt, (ev) => {
      ev.preventDefault();
      dropzoneEl.classList.add("drag-over");
    })
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropzoneEl.addEventListener(evt, (ev) => {
      ev.preventDefault();
      dropzoneEl.classList.remove("drag-over");
    })
  );
  dropzoneEl.addEventListener("drop", (ev) => onFiles(ev.dataTransfer.files));
}

function dropzoneHtml(id, title, hint, opts = "") {
  // aria-label directly on the (visually hidden) input, not just the wrapping <label> — a plain
  // <label for> association here doesn't reliably reach assistive tech for file inputs (the same
  // gap was found and fixed the same way in share's upload dropzone).
  return `
    <label for="${id}" class="drop-zone drop-zone-lg" id="${id}-zone">
      ${stackIcon("upload", 24)}
      <span class="drop-zone-title">${escapeHtml(title)}</span>
      <span class="muted">${hint}</span>
      <input id="${id}" type="file" class="sr-only" aria-label="${escapeHtml(title)}" ${opts}>
    </label>
  `;
}

// Masked-by-default password field with an eye toggle — the stack's standing pattern for any
// credential/passphrase input (see e.g. PFX passwords below).
function passwordFieldHtml(id, label) {
  return `
    <div class="options-row">
      <label for="${id}">${escapeHtml(label)}</label>
      <div class="input-with-actions">
        <input id="${id}" type="password" autocomplete="new-password">
        <button type="button" class="btn-icon" id="${id}-toggle" aria-label="Passwort anzeigen" title="Anzeigen">${stackIcon("eye")}</button>
      </div>
    </div>
  `;
}

// Aufdecken über stackReveal (copy.js): aria-pressed, Auge ↔ Auge-zu, nach 30 s und beim Tab-Wechsel
// wieder maskiert.
function wirePasswordToggle(id) {
  const input = document.getElementById(id);
  const btn = document.getElementById(`${id}-toggle`);
  if (!input || !btn) return;
  stackReveal(btn, input);
}

// Reorderable file list, used by PDF-Zusammenführen and Aus-Bildern-PDF. Drag-and-drop is mouse
// only (HTML5 DnD does not fire from touch input), so up/down buttons are the primary way to
// reorder on a phone at 375px — dragging is a bonus for desktop, not the only way. Returns
// {getFiles(), html} — call wire() after the caller injects `html` into the DOM.
function makeReorderableFileList(initialFiles) {
  let files = [...initialFiles];
  const upSvg = stackIcon("arrow-up");
  const downSvg = stackIcon("arrow-down");
  const removeSvg = stackIcon("close");

  function html(containerId) {
    return `
      <ul class="tool-files reorder-list" id="${containerId}">
        ${files
          .map(
            (f, i) => `
          <li class="tool-file" draggable="true" data-index="${i}">
            <span class="tool-file-name">${escapeHtml(f.name)}</span>
            <span class="tool-file-meta">${formatBytes(f.size)}</span>
            <span class="tool-file-actions">
              <button type="button" class="btn-icon" data-up="${i}" aria-label="Nach oben" ${i === 0 ? "disabled" : ""}>${upSvg}</button>
              <button type="button" class="btn-icon" data-down="${i}" aria-label="Nach unten" ${i === files.length - 1 ? "disabled" : ""}>${downSvg}</button>
              <button type="button" class="btn-icon" data-remove="${i}" aria-label="Entfernen">${removeSvg}</button>
            </span>
          </li>`
          )
          .join("")}
      </ul>
    `;
  }
  function wire(containerId, onChange) {
    const container = document.getElementById(containerId);
    if (!container) return;
    let dragIndex = null;
    container.querySelectorAll("li").forEach((li) => {
      li.addEventListener("dragstart", () => {
        dragIndex = Number(li.dataset.index);
      });
      li.addEventListener("dragover", (ev) => ev.preventDefault());
      li.addEventListener("drop", (ev) => {
        ev.preventDefault();
        const dropIndex = Number(li.dataset.index);
        if (dragIndex === null || dragIndex === dropIndex) return;
        const moved = files.splice(dragIndex, 1)[0];
        files.splice(dropIndex, 0, moved);
        onChange();
      });
    });
    container.querySelectorAll("[data-up]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.up);
        if (i > 0) [files[i - 1], files[i]] = [files[i], files[i - 1]];
        onChange();
      });
    });
    container.querySelectorAll("[data-down]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.down);
        if (i < files.length - 1) [files[i], files[i + 1]] = [files[i + 1], files[i]];
        onChange();
      });
    });
    container.querySelectorAll("[data-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        files.splice(Number(btn.dataset.remove), 1);
        onChange();
      });
    });
  }
  return {
    getFiles: () => files,
    setFiles: (f) => (files = [...f]),
    addFiles: (f) => (files = [...files, ...f]),
    html,
    wire,
  };
}
