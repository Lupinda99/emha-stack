// Mailings: create with live preview, recipient CSV paste, recipient table, ZIP export, recipient
// timeline with the forwarded-suspected badge.
(function () {
  const g = window.go;
  const esc = g.escapeHtml;

  window.renderMailingList = async function () {
    g.view.innerHTML = `${g.pageHead("Mailings", { active: "mailings", actions: `<button type="button" class="btn btn-primary" id="new-btn" data-shortcut="new" data-perm="go.links">+ Neues Mailing</button>` })}<div class="card">
      <p class="muted">Personalisierte E-Mails mit Pixel + Links pro Empfänger. Versand: fertiges HTML kopieren oder als ZIP herunterladen (SMTP-Versand folgt).</p>
      <div class="filter-bar"><label class="check"><input type="checkbox" id="show-inactive"> Inaktive Kunden</label></div>
      <div id="create-slot"></div>
      <div id="list"><p class="muted">Lade …</p></div></div>`;
    document.getElementById("new-btn").addEventListener("click", showCreate);
    document.getElementById("show-inactive").addEventListener("change", reload);
    await reload();
  };

  async function reload() {
    const toggle = document.getElementById("show-inactive");
    const { items } = await g.api("GET", toggle && toggle.checked ? "/api/mailings?inactive=1" : "/api/mailings");
    document.getElementById("list").innerHTML = items.length
      ? items.map((m) => `<a class="link-row" href="#/mailing/${m.id}"><div class="link-row-main"><div class="link-row-code">${esc(m.name)}</div><div class="muted link-row-target">${esc(m.subject || "")}</div></div><div class="link-row-stats"><span>${g.fmtNum(m.recipient_count)} Empfänger</span><span class="muted">${g.fmtNum(m.open_count)} Öffnungen</span></div></a>`).join("")
      : `<p class="muted">Noch keine Mailings.</p>`;
  }

  function showCreate() {
    const slot = document.getElementById("create-slot");
    slot.innerHTML = `<div class="create-fields">
      <label>Name</label><input type="text" id="m-name">
      <label>Betreff</label><input type="text" id="m-subject">
      <label>HTML-Vorlage <span class="muted">— Platzhalter: {{name}}, {{email}}, {{link:code}}, {{image:token}}, {{file:token}}, {{pixel}}</span></label>
      <textarea id="m-body" rows="8" placeholder="Hallo {{name}}, …"></textarea>
      <div class="create-actions"><button type="button" class="btn btn-ghost" id="m-cancel">Abbrechen</button><button type="button" class="btn btn-primary" id="m-save">Erstellen</button></div>
      <div id="m-result"></div></div>`;
    document.getElementById("m-cancel").addEventListener("click", () => (slot.innerHTML = ""));
    document.getElementById("m-save").addEventListener("click", async () => {
      try {
        const item = (await g.api("POST", "/api/mailings", { name: v("m-name"), subject: v("m-subject"), body_html: document.getElementById("m-body").value })).item;
        window.location.hash = `#/mailing/${item.id}`;
      } catch (e) {
        document.getElementById("m-result").innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      }
    });
  }

  window.renderMailingDetail = async function (id) {
    g.view.innerHTML = `${g.pageHead("Mailing", { active: "mailings", crumb: '<a href="#/mailings">Mailings</a>' })}<div class="card"><a href="#/mailings" class="btn btn-ghost back-link">← Mailings</a><div id="d"><p class="muted">Lade …</p></div></div>`;
    let m;
    try {
      m = (await g.api("GET", `/api/mailings/${id}`)).item;
    } catch {
      document.getElementById("d").innerHTML = `<p class="muted">Nicht gefunden.</p>`;
      return;
    }
    g.setDocTitle(m.name);
    document.getElementById("d").innerHTML = `
      <h2>${esc(m.name)}</h2>
      <p class="muted">${esc(m.subject || "")}</p>
      <div class="two-col">
        <div>
          <h3>Vorlage</h3>
          <textarea id="m-body" rows="10">${esc(m.body_html)}</textarea>
          <div class="create-actions"><button type="button" class="btn btn-ghost" id="save-body" data-perm="go.links">Vorlage speichern</button><button type="button" class="btn btn-ghost" id="refresh-preview">Vorschau aktualisieren</button></div>
          <h3>Empfänger einfügen (CSV)</h3>
          <p class="muted">Format: <code>email;name;feld1…</code> — erste Zeile Kopfzeile. Trennzeichen ; oder ,.</p>
          <textarea id="rec-csv" rows="5" placeholder="email;name&#10;anna@kunde.de;Anna"></textarea>
          <button type="button" class="btn btn-primary" id="add-rec" data-perm="go.links">Empfänger hinzufügen</button>
          <div id="rec-result"></div>
        </div>
        <div>
          <h3>Vorschau</h3>
          <div class="preview-box" id="preview"><p class="muted">—</p></div>
          <div id="unknown-slot"></div>
        </div>
      </div>
      <div class="view-header"><h3>Empfänger</h3><a class="btn btn-ghost" id="export-btn" data-perm="go.links" href="/api/mailings/${id}/export.zip">Alle als ZIP</a></div>
      <div id="rec-list"><p class="muted">Lade …</p></div>
      <div class="danger-zone"><button type="button" class="btn btn-danger" id="delete-btn" data-perm="go.links">Mailing löschen</button></div>`;

    const preview = async () => {
      try {
        const pv = await g.api("POST", `/api/mailings/${id}/preview`, {});
        // Die Vorlage ist fremdes HTML (oft aus einem Mailprogramm eingefügt): in einem
        // abgeschotteten iframe statt direkt ins DOM, damit ihr <style> nicht die Oberfläche
        // umgestaltet und kein Formular/Markup im App-Kontext landet.
        const box = document.getElementById("preview");
        if (!pv.html) {
          box.innerHTML = `<p class="muted">—</p>`;
        } else {
          const frame = document.createElement("iframe");
          // Ohne allow-scripts/allow-forms: kein Skript, kein Formularversand. allow-same-origin
          // nur, damit die Bilder der Vorlage (go-eigene /i/-Adressen) unter img-src 'self' laden.
          frame.setAttribute("sandbox", "allow-same-origin");
          frame.setAttribute("title", "Vorschau der Mailing-Vorlage");
          frame.className = "preview-frame";
          frame.srcdoc = pv.html;
          box.replaceChildren(frame);
        }
        document.getElementById("unknown-slot").innerHTML = pv.unknown.length ? `<p class="field-error">Unbekannte Platzhalter: ${pv.unknown.map(esc).join(", ")}</p>` : "";
      } catch (e) {
        document.getElementById("preview").innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      }
    };
    const loadRecs = async () => {
      const { items } = await g.api("GET", `/api/mailings/${id}/recipients`);
      document.getElementById("rec-list").innerHTML = items.length
        ? `<div class="table-scroll"><table class="data-table hits-table"><caption class="sr-only">Empfänger</caption><thead><tr><th scope="col">E-Mail</th><th scope="col">Name</th><th scope="col">Status</th><th scope="col">Öffnungen</th><th scope="col">Klicks</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead><tbody>${items
            .map((r) => `<tr><td><a href="#/mailing/${id}/recipient/${r.id}">${r.pseudonymized_at ? "Empfänger (pseudonymisiert)" : esc(r.email)}</a></td><td>${esc(r.name || "")}</td><td>${r.clicks ? g.badge("geklickt", "mode") : r.opens ? g.badge("geöffnet", "proxied") : '<span class="muted">—</span>'}</td><td>${r.opens}</td><td>${r.clicks}</td><td><button type="button" class="btn btn-ghost del-rec" data-perm="go.links" data-id="${r.id}">✕</button></td></tr>`)
            .join("")}</tbody></table></div>`
        : `<p class="muted">Noch keine Empfänger.</p>`;
      document.getElementById("rec-list").querySelectorAll(".del-rec").forEach((b) => b.addEventListener("click", async () => {
        await g.api("DELETE", `/api/mailings/${id}/recipients/${b.dataset.id}`);
        loadRecs();
      }));
    };
    document.getElementById("save-body").addEventListener("click", async () => {
      await g.api("PATCH", `/api/mailings/${id}`, { body_html: document.getElementById("m-body").value });
      preview();
    });
    document.getElementById("refresh-preview").addEventListener("click", preview);
    document.getElementById("add-rec").addEventListener("click", async () => {
      if (!document.getElementById("rec-csv").value.trim()) {
        document.getElementById("rec-result").innerHTML = `<p class="field-error" role="alert">Bitte Empfänger eintragen (eine Zeile pro Empfänger).</p>`;
        document.getElementById("rec-csv").focus();
        return;
      }
      const r = await g.api("POST", `/api/mailings/${id}/recipients`, { csv: document.getElementById("rec-csv").value });
      document.getElementById("rec-result").innerHTML = `<p class="muted">${r.added} hinzugefügt.${r.errors.length ? " " + r.errors.length + " Fehler: " + r.errors.map((e) => esc(e.message)).join("; ") : ""}</p>`;
      document.getElementById("rec-csv").value = "";
      loadRecs();
      preview();
    });
    document.getElementById("delete-btn").addEventListener("click", async () => {
      if (!await stackDialog.confirm("Mailing löschen?")) return;
      await g.api("DELETE", `/api/mailings/${id}`);
      window.location.hash = "#/mailings";
    });
    await preview();
    await loadRecs();
  };

  window.renderRecipientDetail = async function (mid, rid) {
    g.view.innerHTML = `${g.pageHead("Empfänger", { active: "mailings", crumb: '<a href="#/mailings">Mailings</a>' })}<div class="card"><a href="#/mailing/${mid}" class="btn btn-ghost back-link">← Mailing</a><div id="d"><p class="muted">Lade …</p></div></div>`;
    let data;
    try {
      data = await g.api("GET", `/api/mailings/${mid}/recipient/${rid}`);
    } catch {
      document.getElementById("d").innerHTML = `<p class="muted">Nicht gefunden.</p>`;
      return;
    }
    const r = data.recipient;
    g.setDocTitle(r.pseudonymized_at ? "" : r.email);
    const timeline = data.hits.length
      ? data.hits.map((h) => `<div class="live-item"><span class="live-time">${g.formatDate(h.occurred_at)}</span><span class="live-ev">${esc(h.event)}</span><span class="muted">${esc(h.country || "—")}${h.city ? " · " + esc(h.city) : ""} · ${esc(h.os || "")} ${esc(h.browser || "")} · ${esc(h.email_client || "")}</span>${h.is_bot ? g.badge(h.bot_reason || "Bot", "bot") : ""}</div>`).join("")
      : `<p class="muted">Noch keine Aktivität.</p>`;
    document.getElementById("d").innerHTML = `
      <h2>${r.pseudonymized_at ? "Empfänger (pseudonymisiert nach Aufbewahrungsfrist)" : esc(r.email)}</h2>
      <p class="muted">${esc(r.name || "")} ${data.forwarded_suspected ? g.badge("vermutlich weitergeleitet", "forwarded") : ""}</p>
      <h3>Zeitleiste</h3><div class="live-feed">${timeline}</div>`;
  };

  function v(id) {
    return document.getElementById(id).value.trim();
  }
})();
