// Dateien im Kundenportal (P9 portal-eins): Freigaben, die das Team im Dateiversand für diesen
// Kunden „Im Kundenportal anzeigen“ markiert hat, und „Datei an uns senden“. Download und Upload
// laufen ausschließlich über das Portal (nie ein Link auf den Dateiversand). Zustand immer mit
// Zeichen UND Wort, jede Ausgabe über textContent. Die reine Aufbereitung liegt in
// window.portalFilesView (ohne DOM, für portal/test/portal-eins.test.js).
"use strict";
(function () {
  const AVAILABILITY = {
    available: { glyph: "✓", label: "verfügbar", className: "badge st-ok" },
    expired: { glyph: "–", label: "abgelaufen", className: "badge" },
  };
  function availability(status) {
    const a = Object.prototype.hasOwnProperty.call(AVAILABILITY, status) ? AVAILABILITY[status] : AVAILABILITY.expired;
    return { glyph: a.glyph, label: a.label, className: a.className };
  }

  function size(bytes) {
    const n = Number(bytes) || 0;
    const fmt = (v) => new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(v);
    if (n < 1024) return `${n} Byte`;
    if (n < 1024 * 1024) return `${fmt(n / 1024)} KB`;
    return `${fmt(n / (1024 * 1024))} MB`;
  }

  function extOf(name) {
    const m = /\.([^.]+)$/.exec(String(name || "").trim());
    return m ? m[1].toLowerCase() : "";
  }

  // Freundliche Vorprüfung im Browser -- verbindlich prüft der Dateiversand (dieselben Regeln wie
  // bei jedem Upload-Link).
  function precheck(file, limits) {
    const l = limits || {};
    if (!file || !file.size) return "Die Datei ist leer. Bitte wählen Sie eine andere Datei.";
    if (l.maxBytes && file.size > l.maxBytes) return `Die Datei ist zu groß – höchstens ${size(l.maxBytes)} je Datei.`;
    const ext = extOf(file.name);
    if (ext && Array.isArray(l.blockedExtensions) && l.blockedExtensions.includes(ext)) return `Dateien vom Typ „.${ext}“ nehmen wir aus Sicherheitsgründen nicht an.`;
    return null;
  }

  window.portalFilesView = { availability, size, precheck };

  // --- Seite ----------------------------------------------------------------------------------------
  if (typeof document === "undefined" || !window.portalCommon) return;
  const C = window.portalCommon;
  let limits = null;

  function badgeEl(status) {
    const a = availability(status);
    const span = C.el("span", { className: a.className });
    span.appendChild(C.el("span", { "aria-hidden": "true" }, `${a.glyph} `));
    span.appendChild(document.createTextNode(a.label));
    return span;
  }
  const downloadHref = (shareId, fileId) => `/api/dateien/${encodeURIComponent(shareId)}/download${fileId ? `?file=${encodeURIComponent(fileId)}` : ""}`;

  function renderShares(shares) {
    const body = document.getElementById("shares");
    body.textContent = "";
    for (const s of shares) {
      const tr = C.el("tr");
      const name = C.el("td");
      name.appendChild(C.el("strong", {}, s.title));
      if (s.message) name.appendChild(C.el("div", { className: "muted" }, s.message));
      if (s.fileCount > 1) {
        const ul = C.el("ul", { className: "file-queue" });
        for (const f of s.files || []) {
          const li = C.el("li");
          if (s.status === "available") li.appendChild(C.el("a", { className: "file-queue-name", href: downloadHref(s.id, f.id) }, f.name));
          else li.appendChild(C.el("span", { className: "file-queue-name" }, f.name));
          li.appendChild(C.el("span", { className: "file-queue-size" }, size(f.size)));
          ul.appendChild(li);
        }
        name.appendChild(ul);
      }
      tr.appendChild(name);
      tr.appendChild(C.el("td", { className: "num cell-nowrap" }, size(s.size)));
      tr.appendChild(C.el("td", {}, C.formatDate(s.expiresAt, true)));
      const stateTd = C.el("td");
      stateTd.appendChild(badgeEl(s.status));
      tr.appendChild(stateTd);
      const action = C.el("td", { className: "num" });
      if (s.status === "available") action.appendChild(C.el("a", { className: "btn btn-ghost btn-sm", href: downloadHref(s.id) }, s.fileCount > 1 ? "Alle (ZIP)" : "Herunterladen"));
      tr.appendChild(action);
      body.appendChild(tr);
    }
    C.cardTable(body.closest("table"), { title: "Datei", status: "Zustand" });
    document.getElementById("shares-empty").hidden = shares.length > 0;
    document.getElementById("shares-section").hidden = false;
  }

  function renderSent(list) {
    const body = document.getElementById("sent");
    body.textContent = "";
    for (const u of list) {
      const tr = C.el("tr");
      tr.appendChild(C.el("td", {}, u.name));
      tr.appendChild(C.el("td", { className: "num cell-nowrap" }, size(u.size)));
      tr.appendChild(C.el("td", {}, C.formatDate(u.uploadedAt, true)));
      tr.appendChild(C.el("td", {}, u.by || "–"));
      body.appendChild(tr);
    }
    C.cardTable(body.closest("table"), { title: "Datei" });
    document.getElementById("sent-wrap").hidden = list.length === 0;
  }

  // --- Datei an uns senden -----------------------------------------------------------------------------
  const fileEl = document.getElementById("send-file");
  const dropZone = document.getElementById("send-drop-zone");
  const queue = document.getElementById("send-queue");
  const sendForm = document.getElementById("send-form");
  // Fehlerzeile über den gemeinsamen Helfer (shared/dialog.js): „message“ leer setzt sie zurück.
  const showError = (message) => window.stackDialog.fieldError(sendForm, message || "", null, { focus: false });
  const submit = document.getElementById("send-submit");
  const done = document.getElementById("send-done");
  let chosen = null;

  function choose(file) {
    chosen = file || null;
    queue.textContent = "";
    showError("");
    done.hidden = true;
    if (!chosen) {
      submit.disabled = true;
      return;
    }
    const li = C.el("li");
    li.appendChild(C.el("span", { className: "file-queue-name" }, chosen.name));
    li.appendChild(C.el("span", { className: "file-queue-size", id: "send-progress" }, size(chosen.size)));
    queue.appendChild(li);
    const problem = precheck(chosen, limits);
    showError(problem);
    submit.disabled = !!problem;
  }
  fileEl.addEventListener("change", () => choose(fileEl.files && fileEl.files[0]));
  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    if (e.dataTransfer && e.dataTransfer.files.length) choose(e.dataTransfer.files[0]);
  });

  // XMLHttpRequest statt fetch: nur so gibt es einen Fortschritt beim Hochladen.
  function sendFile(file) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/dateien/senden");
      xhr.setRequestHeader("Accept", "application/json");
      xhr.setRequestHeader("X-Portal-CSRF", (C.me() || {}).csrfToken || "");
      xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      const progress = document.getElementById("send-progress");
      xhr.upload.addEventListener("progress", (e) => {
        if (progress && e.lengthComputable) progress.textContent = `wird gesendet … ${Math.round((e.loaded / e.total) * 100)} %`;
      });
      xhr.addEventListener("load", () => {
        let data = {};
        try {
          data = JSON.parse(xhr.responseText || "{}");
        } catch {
          data = {};
        }
        resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
      });
      xhr.addEventListener("error", () => resolve({ ok: false, status: 0, data: { error: "Die Verbindung wurde unterbrochen. Bitte versuchen Sie es erneut." } }));
      xhr.send(file);
    });
  }

  document.getElementById("send-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!chosen) return;
    const problem = precheck(chosen, limits);
    if (problem) {
      showError(problem);
      return;
    }
    submit.disabled = true;
    showError("");
    const r = await sendFile(chosen);
    if (!r.ok) {
      showError(r.error);
      if (r.status === 409) document.getElementById("send-closed").hidden = false;
      submit.disabled = false;
      return;
    }
    done.textContent = `Danke – „${r.data.file && r.data.file.name ? r.data.file.name : chosen.name}“ ist bei uns angekommen. Wir melden uns, falls wir Rückfragen haben.`;
    done.hidden = false;
    fileEl.value = "";
    chosen = null;
    queue.textContent = "";
    load();
  });

  async function load() {
    const r = await C.api("GET", "/api/dateien");
    document.getElementById("loading").hidden = true;
    if (r.status === 404) {
      document.getElementById("off").hidden = false;
      return;
    }
    if (!r.ok) {
      window.stackDialog.error(r.error);
      return;
    }
    renderShares(r.data.shares || []);
    const send = r.data.send;
    if (send) {
      limits = send.limits || null;
      if (limits && limits.maxBytes) document.getElementById("send-max").textContent = size(limits.maxBytes);
      document.getElementById("send-form").hidden = !send.open;
      document.getElementById("send-closed").hidden = !!send.open;
      renderSent(send.uploads || []);
      document.getElementById("send-section").hidden = false;
    }
    document.getElementById("partial").hidden = !r.data.partial;
  }

  C.requireMe().then((me) => {
    if (!me) return;
    // Nicht freigeschaltet: nicht beim Server nachfragen (404 = rote Konsolenzeile), gleich die Hinweisseite zeigen.
    if (!(me.sections || []).includes("files")) {
      document.getElementById("loading").hidden = true;
      document.getElementById("off").hidden = false;
      return;
    }
    load();
  });
})();
