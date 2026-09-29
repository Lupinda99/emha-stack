// Neues Ticket (Schritt 3). Kategorie/Priorität kommen aus /api/meta (die vom Betreiber
// freigegebene, kurze Liste, tickets/lib/settings.js) -- nichts davon steht hier fest verdrahtet.
"use strict";
(function () {
  const C = window.portalCommon;
  const form = document.getElementById("new-ticket-form");
  const titleEl = document.getElementById("nt-title");
  const descEl = document.getElementById("nt-description");
  const categoryEl = document.getElementById("nt-category");
  const priorityEl = document.getElementById("nt-priority");
  const filesEl = document.getElementById("nt-files");
  const filesHint = document.getElementById("nt-files-hint");
  const submitBtn = document.getElementById("submit-btn");

  function setError(id, message) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message || "";
    el.hidden = !message;
  }
  function clearErrors() {
    ["nt-title-error", "nt-description-error", "nt-category-error", "nt-files-error", "form-error"].forEach((id) => setError(id, ""));
  }

  // Anhänge: Drop-Zone aus tokens.css um das versteckte Dateifeld, darunter eine Zeile je Datei.
  const dropZone = document.getElementById("nt-drop-zone");
  const filesList = document.getElementById("nt-files-list");
  const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toLocaleString("de-DE", { maximumFractionDigits: 1 }) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");
  function renderFiles() {
    filesList.textContent = "";
    for (const f of Array.from(filesEl.files || [])) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "file-queue-name";
      name.textContent = f.name;
      const size = document.createElement("span");
      size.className = "file-queue-size";
      size.textContent = fmtSize(f.size);
      li.append(name, size);
      filesList.appendChild(li);
    }
  }
  filesEl.addEventListener("change", renderFiles);
  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    if (e.dataTransfer && e.dataTransfer.files.length) {
      filesEl.files = e.dataTransfer.files;
      renderFiles();
    }
  });

  let meta = null;

  async function loadMeta() {
    const r = await C.api("GET", "/api/meta");
    if (!r.ok) {
      setError("form-error", r.data.error || "Konnte nicht geladen werden.");
      submitBtn.disabled = true;
      return;
    }
    meta = r.data;
    categoryEl.textContent = "";
    if (!meta.categories || meta.categories.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Keine Kategorie verfügbar -- bitte wenden Sie sich telefonisch an uns.";
      categoryEl.appendChild(opt);
      submitBtn.disabled = true;
      return;
    }
    for (const c of meta.categories) {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      categoryEl.appendChild(opt);
    }
    filesHint.textContent = `Erlaubt: ${(meta.types || []).map((t) => "." + t).join(", ")} -- bis ${Math.round((meta.maxBytes || 0) / (1024 * 1024))} MB je Datei, höchstens ${meta.maxFiles || 5} Dateien.`;
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    clearErrors();
    let ok = true;
    if (!titleEl.value.trim()) { setError("nt-title-error", "Bitte einen Titel angeben."); ok = false; }
    if (!descEl.value.trim()) { setError("nt-description-error", "Bitte eine Beschreibung angeben."); ok = false; }
    if (!categoryEl.value) { setError("nt-category-error", "Bitte eine Kategorie wählen."); ok = false; }
    const files = Array.from(filesEl.files || []);
    if (meta && files.length > (meta.maxFiles || 5)) { setError("nt-files-error", `Höchstens ${meta.maxFiles} Dateien je Anfrage.`); ok = false; }
    if (!ok) return;
    submitBtn.disabled = true;
    submitBtn.classList.add("is-busy");
    try {
      const r = await C.apiUpload(
        "POST",
        "/api/tickets",
        { title: titleEl.value.trim(), description: descEl.value.trim(), category: categoryEl.value, priority: priorityEl.value },
        files
      );
      if (!r.ok) throw new Error(r.data.error || `Fehler (${r.status})`);
      location.href = `/ticket.html?ref=${encodeURIComponent(r.data.ref)}`;
    } catch (err) {
      setError("form-error", err.message);
      submitBtn.disabled = false;
      submitBtn.classList.remove("is-busy");
    }
  });

  C.requireMe().then((me2) => {
    if (me2) loadMeta();
  });
})();
