// Bausteine, die jedes Werkzeug unten braucht — eine Kopie statt zwölf.
const view = document.getElementById("view");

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
  const res = await fetch(path, opts);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Fehler (${res.status})`);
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
  return `<a href="#/" class="btn btn-ghost btn-sm" style="margin-bottom:var(--space-4);">← Zur Übersicht</a>`;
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
    <label for="${id}" class="dropzone" id="${id}-zone">
      <span class="dropzone-title">${escapeHtml(title)}</span>
      <span class="muted">${hint}</span>
      <input id="${id}" type="file" class="sr-only" aria-label="${escapeHtml(title)}" ${opts}>
    </label>
  `;
}

const EYE_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-7-11-7a20.3 20.3 0 0 1 5.06-5.94M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 7 11 7a20.4 20.4 0 0 1-2.16 3.19"></path><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"></path><path d="M1 1l22 22"></path></svg>`;

// Masked-by-default password field with an eye toggle — the stack's standing pattern for any
// credential/passphrase input (see e.g. PFX passwords below).
function passwordFieldHtml(id, label) {
  return `
    <div class="options-row">
      <label for="${id}">${escapeHtml(label)}</label>
      <div style="display:flex; gap:var(--space-2);">
        <input id="${id}" type="password" autocomplete="new-password" style="flex:1;">
        <button type="button" class="icon-btn" id="${id}-toggle" aria-label="Passwort anzeigen">${EYE_SVG}</button>
      </div>
    </div>
  `;
}

function wirePasswordToggle(id) {
  const input = document.getElementById(id);
  const btn = document.getElementById(`${id}-toggle`);
  if (!input || !btn) return;
  btn.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    btn.innerHTML = showing ? EYE_SVG : EYE_OFF_SVG;
    btn.setAttribute("aria-label", showing ? "Passwort anzeigen" : "Passwort verbergen");
  });
}

// Reorderable file list, used by PDF-Zusammenführen and Aus-Bildern-PDF. Drag-and-drop is mouse
// only (HTML5 DnD does not fire from touch input), so up/down buttons are the primary way to
// reorder on a phone at 375px — dragging is a bonus for desktop, not the only way. Returns
// {getFiles(), html} — call wire() after the caller injects `html` into the DOM.
function makeReorderableFileList(initialFiles) {
  let files = [...initialFiles];
  const upSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"></path></svg>`;
  const downSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12l7 7 7-7"></path></svg>`;
  const removeSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg>`;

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
