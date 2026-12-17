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

async function downloadResponse(res, fallbackName) {
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  const filename = match ? decodeURIComponent(match[1]) : fallbackName;
  downloadBlob(await res.blob(), filename);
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

function toolBackLink() {
  return `<a href="#/" class="btn btn-ghost btn-sm tool-back-link">← Zur Übersicht</a>`;
}

// Seitenkopf für jede Werkzeugansicht (Bauregel 5, Re-Audit R4 Paket convert-1): H1 (+ Einleitung)
// gehört ÜBER die erste Karte, nie in sie hinein — sonst greift auf dem Handy weder das
// .view-header-Umbruchverhalten noch die Brotkrumen-Kürzung aus shared/tokens.css. `titleHtml`/
// `introHtml` sind bereits fertiges HTML (escapeHtml() liegt beim Aufrufer, genau wie vorher an der
// H1/<p> selbst) — so bleibt jede Stelle unten eine reine Verschiebung ohne Änderung am Inhalt.
function toolHeader(titleHtml, introHtml = "") {
  return `<div class="view-header"><div><h1>${titleHtml}</h1>${introHtml ? `<p class="muted">${introHtml}</p>` : ""}</div></div>`;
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
      <ul class="result-list" id="${containerId}" style="max-height:none;">
        ${files
          .map(
            (f, i) => `
          <li draggable="true" data-index="${i}" style="display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); cursor:grab;">
            <span style="overflow:hidden; text-overflow:ellipsis;">${escapeHtml(f.name)} <span class="muted">(${formatBytes(f.size)})</span></span>
            <span style="display:flex; gap:var(--space-1); flex-shrink:0;">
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
