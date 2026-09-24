// List / detail / create / edit for the five carrier types, parameterised by a small per-type
// config. Links/pixels/sites create via JSON; images/files via a raw upload (file picker).
(function () {
  const g = window.go;
  const esc = g.escapeHtml;
  const W = window.goWidgets;

  const CFG = {
    link: { plural: "Links", singular: "Link", nav: "links", api: "links", hasUpload: false },
    pixel: { plural: "Tracking-Pixel", singular: "Pixel", nav: "pixels", api: "pixels", hasUpload: false },
    image: { plural: "Getrackte Bilder", singular: "Bild", nav: "images", api: "images", hasUpload: "image" },
    file: { plural: "Getrackte Dateien", singular: "Datei", nav: "files", api: "files", hasUpload: "file" },
    site: { plural: "Websites", singular: "Website", nav: "sites", api: "sites", hasUpload: false },
  };

  // Zuletzt vom Kundenstamm-Proxy geladene Kunden — merkt sich showCreate() für customerFields(),
  // damit der Text im Combobox-Feld beim Absenden auf { id, number, name } zurückgeführt werden kann.
  let lastCustomers = [];
  function customerLabel(c) {
    return c.number ? `${c.number} – ${c.name}` : c.name;
  }

  async function loadCampaigns() {
    try {
      return (await g.api("GET", "/api/campaigns")).items || [];
    } catch {
      return [];
    }
  }
  async function loadCustomers() {
    try {
      return (await g.api("GET", "/api/customers")).customers || [];
    } catch {
      return [];
    }
  }

  window.renderCarrierList = async function (type, customerCentralId) {
    const c = CFG[type];
    g.view.innerHTML = `
      ${g.pageHead(c.plural, { active: c.nav, actions: `<button type="button" class="btn btn-primary" id="new-btn">+ Neu</button>` })}
      <div class="card">
        <div class="filter-bar">
          <input type="search" id="q" placeholder="Suchen …" class="filter-input">
          <select id="sort"><option value="recent">Neueste</option><option value="hits">Meiste Treffer</option><option value="name">Name</option></select>
          <label class="check"><input type="checkbox" id="show-archived"> Archiv</label>
          <label class="check"><input type="checkbox" id="show-inactive"${customerCentralId ? " checked disabled" : ""}> Inaktive Kunden</label>
        </div>
        <div id="create-slot"></div>
        <div id="list"><p class="muted">Lade …</p></div>
      </div>`;
    const reload = async () => {
      const q = document.getElementById("q").value.trim();
      const sort = document.getElementById("sort").value;
      const archived = document.getElementById("show-archived").checked ? "&archived=1" : "";
      const inactive = document.getElementById("show-inactive").checked ? "&inactive=1" : "";
      const cust = customerCentralId ? `&customer_central_id=${encodeURIComponent(customerCentralId)}` : "";
      const { items } = await g.api("GET", `/api/${c.api}?q=${encodeURIComponent(q)}&sort=${sort}${archived}${inactive}${cust}`);
      document.getElementById("list").innerHTML = items.length ? items.map((it) => rowHtml(type, it)).join("") : `<p class="muted">Nichts gefunden.</p>`;
    };
    document.getElementById("q").addEventListener("input", debounce(reload, 250));
    document.getElementById("sort").addEventListener("change", reload);
    document.getElementById("show-archived").addEventListener("change", reload);
    document.getElementById("show-inactive").addEventListener("change", reload);
    document.getElementById("new-btn").addEventListener("click", () => showCreate(type, reload));
    await reload();
  };

  // Kunde in der Listenzeile (aktueller Name aus dem Kundenstamm), inaktive mit Wort gekennzeichnet.
  function customerSuffix(it) {
    if (!it.customer_name) return "";
    return ` · ${esc(it.customer_name)}${it.customer_inactive ? " (inaktiv)" : ""}`;
  }

  function rowHtml(type, it) {
    const title = type === "link" ? esc(it.short_code) + (it.title ? " · " + esc(it.title) : "") : esc(it.name);
    const base = type === "link" ? esc(it.target_url) : type === "site" ? esc(it.domain || "—") : `erstellt ${g.formatDate(it.created_at)}`;
    const sub = base + customerSuffix(it);
    return `<a class="link-row" href="#/${type}/${it.id}"><div class="link-row-main"><div class="link-row-code">${title}</div><div class="muted link-row-target">${sub}</div></div><div class="link-row-stats"><span>${g.fmtNum(it.hit_count)} Treffer</span><span class="muted">${g.fmtNum(it.unique_count)} unique</span></div></a>`;
  }

  async function showCreate(type, reload) {
    const c = CFG[type];
    const slot = document.getElementById("create-slot");
    const [campaigns, customers] = await Promise.all([loadCampaigns(), loadCustomers()]);
    lastCustomers = customers;
    const campOpts = `<option value="">— keine —</option>` + campaigns.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
    // Combobox mit Suche (Auftrag Variante B): natives <input list> + <datalist> statt <select> —
    // filterbar per Tastatur, erlaubt trotzdem Freitext, wenn der gewünschte Kunde nicht (mehr)
    // in der Liste steht. Ohne erreichbaren Kundenstamm bleibt es beim reinen Freitextfeld.
    const custField = customers.length
      ? `<label for="f-customer">Kunde</label><input type="text" id="f-customer" list="f-customer-list" placeholder="Kunde suchen …" autocomplete="off">
         <datalist id="f-customer-list">${customers.map((x) => `<option value="${esc(customerLabel(x))}">`).join("")}</datalist>`
      : `<label for="f-customer-name">Kunde (Freitext)</label><input type="text" id="f-customer-name">`;
    let fields = "";
    if (type === "link") {
      fields = `
        <label for="f-target">Ziel-URL</label><input type="url" id="f-target" placeholder="https://…">
        <label for="f-title">Titel (optional)</label><input type="text" id="f-title">
        <label for="f-code">Eigener Code (optional)</label><input type="text" id="f-code">
        <label for="f-capture">Modus</label><select id="f-capture"><option value="redirect">Sofort-Weiterleitung</option><option value="beacon">Zwischenseite (mehr Client-Daten)</option><option value="gps">Mit Standort-Abfrage</option></select>
        <details><summary>UTM-Parameter</summary>
          <label>Source</label><input type="text" id="f-utm-source">
          <label>Medium</label><input type="text" id="f-utm-medium">
          <label>Campaign</label><input type="text" id="f-utm-campaign">
        </details>
        <label for="f-expires">Läuft ab am (optional)</label><input type="datetime-local" id="f-expires">`;
    } else if (type === "pixel") {
      fields = `<label for="f-name">Name</label><input type="text" id="f-name" placeholder="z.B. Newsletter September">`;
    } else if (type === "site") {
      fields = `<label for="f-name">Name</label><input type="text" id="f-name"><label for="f-domain">Domain (optional)</label><input type="text" id="f-domain" placeholder="kunde.de">`;
    } else if (c.hasUpload) {
      fields = `<label for="f-name">Name</label><input type="text" id="f-name"><label for="f-file">${type === "image" ? "Bild" : "Datei"} auswählen</label><input type="file" id="f-file"${type === "image" ? ' accept="image/png,image/jpeg,image/gif,image/webp"' : ""}>`;
    }
    slot.innerHTML = `<div class="create-fields">${fields}
      <label for="f-campaign">Kampagne <span class="muted">(optional)</span></label><select id="f-campaign">${campOpts}</select>
      ${custField}
      <div class="create-actions"><button type="button" class="btn btn-ghost" id="cancel">Abbrechen</button><button type="button" class="btn btn-primary" id="save">Erstellen</button></div>
      <div id="create-result"></div></div>`;
    document.getElementById("cancel").addEventListener("click", () => (slot.innerHTML = ""));
    document.getElementById("save").addEventListener("click", () => submitCreate(type, reload, slot));
  }

  function customerFields() {
    const sel = document.getElementById("f-customer");
    if (sel) {
      const val = sel.value.trim();
      const match = lastCustomers.find((x) => customerLabel(x) === val || x.name === val);
      if (match) return { customer_central_id: match.id, customer_name: match.name };
      // Kein Treffer in der Liste: bleibt Freitext (z. B. wenn der Kundenstamm gerade neu geladen
      // wurde oder der gesuchte Kunde noch fehlt) — central_id bleibt in dem Fall leer.
      return { customer_name: val || null };
    }
    const txt = document.getElementById("f-customer-name");
    return { customer_name: txt ? txt.value.trim() : null };
  }

  async function submitCreate(type, reload, slot) {
    const c = CFG[type];
    const btn = document.getElementById("save");
    const resEl = document.getElementById("create-result");
    btn.disabled = true;
    resEl.innerHTML = "";
    try {
      const campaign_id = document.getElementById("f-campaign").value || null;
      const cust = customerFields();
      let created;
      if (c.hasUpload) {
        const fileEl = document.getElementById("f-file");
        const file = fileEl.files[0];
        if (!file) throw new Error("Bitte eine Datei auswählen.");
        const name = document.getElementById("f-name").value.trim() || file.name;
        const qs = new URLSearchParams({ name, filename: file.name });
        if (campaign_id) qs.set("campaign_id", campaign_id);
        if (cust.customer_central_id) qs.set("customer_central_id", cust.customer_central_id);
        if (cust.customer_name) qs.set("customer_name", cust.customer_name);
        const res = await fetch(`/api/${c.api}?${qs}`, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Type": file.type || "" }, body: file });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
        created = data.item;
      } else {
        const body = { campaign_id, ...cust };
        if (type === "link") {
          Object.assign(body, {
            target_url: val("f-target"), title: val("f-title"), custom_code: val("f-code"), capture_mode: val("f-capture"),
            utm_source: val("f-utm-source"), utm_medium: val("f-utm-medium"), utm_campaign: val("f-utm-campaign"),
            expires_at: val("f-expires") ? new Date(val("f-expires")).toISOString() : null,
          });
        } else if (type === "pixel") body.name = val("f-name");
        else if (type === "site") {
          body.name = val("f-name");
          body.domain = val("f-domain");
        }
        created = (await g.api("POST", `/api/${c.api}`, body)).item;
      }
      slot.innerHTML = `<div class="create-success"><p class="muted">${c.singular} erstellt.</p>${snippetBlock(type, created)}</div>`;
      wireCopy(slot);
      reload();
    } catch (e) {
      resEl.innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
    } finally {
      btn.disabled = false;
    }
  }

  function val(id) {
    const el = document.getElementById(id);
    return el ? el.value.trim() : "";
  }
  function debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  }

  function snippetBlock(type, it) {
    if (type === "link") return copyRow(it.short_url);
    if (type === "pixel") return codeCopy(`<img src="${it.pixel_url}" width="1" height="1" alt="" style="display:none">`);
    if (type === "image") return codeCopy(`<img src="${it.image_url}" alt="">`);
    if (type === "file") return copyRow(it.file_url);
    if (type === "site") return codeCopy(it.snippet);
    return "";
  }
  function copyRow(url) {
    return `<div class="link-copy-row"><input type="text" readonly value="${esc(url)}"><button type="button" class="btn btn-ghost copy-btn" data-copy="${esc(url)}">Kopieren</button></div>`;
  }
  function codeCopy(code) {
    return `<pre class="code-block">${esc(code)}</pre><button type="button" class="btn btn-ghost copy-btn" data-copy="${esc(code)}">Snippet kopieren</button>`;
  }
  function wireCopy(root) {
    root.querySelectorAll(".copy-btn").forEach((b) => b.addEventListener("click", () => g.copyToClipboard(b.dataset.copy, b)));
  }

  window.renderCarrierDetail = async function (type, id) {
    const c = CFG[type];
    g.view.innerHTML = `${g.pageHead(c.plural, { active: c.nav })}<div class="card"><a href="#/${c.nav}" class="btn btn-ghost back-link">← ${c.plural}</a><div id="detail"><p class="muted">Lade …</p></div></div>`;
    let item;
    try {
      item = (await g.api("GET", `/api/${c.api}/${id}`)).item;
    } catch {
      document.getElementById("detail").innerHTML = `<p class="muted">Nicht gefunden.</p>`;
      return;
    }
    const head = type === "link" ? esc(item.title || item.short_code) : esc(item.name);
    const rangeId = "range-slot";
    document.getElementById("detail").innerHTML = `
      <h2>${head}</h2>
      ${snippetBlock(type, item)}
      ${type === "link" ? `<p class="muted target-line">→ ${esc(item.target_url)} <span class="badge badge-mode">${esc(item.capture_mode)}</span></p>` : ""}
      ${type === "link" ? `<h3>QR-Code</h3><img src="/api/links/${item.id}/qr.png" alt="QR" class="qr-image"><a class="btn btn-ghost" href="/api/links/${item.id}/qr.png" download="${esc(item.short_code)}-qr.png">QR herunterladen</a>` : ""}
      <div id="${rangeId}"></div>
      <div id="stats-body"><p class="muted">Lade …</p></div>
      <h3>Treffer</h3><div id="hits-body"></div>
      <div class="danger-zone">
        ${type === "link" ? `<button type="button" class="btn btn-ghost" id="edit-btn">Bearbeiten</button>` : ""}
        <button type="button" class="btn btn-ghost" id="archive-btn">${item.archived_at ? "Wiederherstellen" : "Archivieren"}</button>
        <button type="button" class="btn btn-ghost" id="delete-btn" style="color:var(--danger)">Löschen</button>
      </div>`;
    wireCopy(document.getElementById("detail"));
    const rangeSlot = document.getElementById(rangeId);
    rangeSlot.innerHTML = W.rangePicker();
    const loadStats = async () => {
      const s = await g.api("GET", `/api/stats/carrier/${type}/${id}?${g.rangeQuery()}`);
      document.getElementById("stats-body").innerHTML = W.statsWidgets(s);
      await loadHits(1);
    };
    const loadHits = async (page) => {
      const data = await g.api("GET", `/api/hits?carrier_type=${type}&carrier_id=${id}&${g.rangeQuery()}&page=${page}`);
      const hb = document.getElementById("hits-body");
      hb.innerHTML = W.hitsTable(data);
      W.wireHitRows(hb);
      const csv = hb.querySelector("#csv-btn");
      if (csv) csv.addEventListener("click", (e) => {
        e.preventDefault();
        window.location.href = `/api/hits.csv?carrier_type=${type}&carrier_id=${id}&${g.rangeQuery()}`;
      });
      hb.querySelectorAll(".page-btn").forEach((b) => b.addEventListener("click", () => loadHits(Number(b.dataset.page))));
    };
    W.wireRangePicker(rangeSlot, loadStats);
    await loadStats();

    if (type === "link") document.getElementById("edit-btn").addEventListener("click", () => editLink(item, () => window.renderCarrierDetail(type, id)));
    document.getElementById("archive-btn").addEventListener("click", async () => {
      await g.api("POST", `/api/${c.api}/${id}/${item.archived_at ? "restore" : "archive"}`);
      window.renderCarrierDetail(type, id);
    });
    document.getElementById("delete-btn").addEventListener("click", async () => {
      if (!await stackDialog.confirm(`${c.singular} endgültig löschen?`)) return;
      await g.api("DELETE", `/api/${c.api}/${id}`);
      window.location.hash = `#/${c.nav}`;
    });
  };

  async function editLink(item, done) {
    const campaigns = await loadCampaigns();
    const body = document.getElementById("detail");
    body.insertAdjacentHTML("afterbegin", `<div class="edit-overlay" id="edit-overlay"><div class="edit-panel create-fields">
      <h3>Link bearbeiten</h3>
      <label>Code</label><input type="text" id="e-code" value="${esc(item.short_code)}">
      <label>Ziel-URL</label><input type="url" id="e-target" value="${esc(item.target_url)}">
      <label>Titel</label><input type="text" id="e-title" value="${esc(item.title || "")}">
      <label>Modus</label><select id="e-capture">${["redirect", "beacon", "gps"].map((m) => `<option value="${m}" ${item.capture_mode === m ? "selected" : ""}>${m}</option>`).join("")}</select>
      <label>Kampagne</label><select id="e-campaign"><option value="">— keine —</option>${campaigns.map((x) => `<option value="${x.id}" ${item.campaign_id === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
      <label>UTM Source</label><input type="text" id="e-utm-source" value="${esc(item.utm_source || "")}">
      <div class="create-actions"><button type="button" class="btn btn-ghost" id="e-cancel">Abbrechen</button><button type="button" class="btn btn-primary" id="e-save">Speichern</button></div>
      <div id="e-result"></div>
    </div></div>`);
    document.getElementById("e-cancel").addEventListener("click", () => document.getElementById("edit-overlay").remove());
    document.getElementById("e-save").addEventListener("click", async () => {
      try {
        await g.api("PATCH", `/api/links/${item.id}`, {
          short_code: val("e-code"), target_url: val("e-target"), title: val("e-title"),
          capture_mode: val("e-capture"), campaign_id: document.getElementById("e-campaign").value || null, utm_source: val("e-utm-source"),
        });
        document.getElementById("edit-overlay").remove();
        done();
      } catch (e) {
        document.getElementById("e-result").innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      }
    });
  }
})();
