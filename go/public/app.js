const view = document.getElementById("view");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function clickCountText(n) {
  return n === 1 ? "1 Klick" : `${n} Klicks`;
}

function formatDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

async function copyToClipboard(text, btn) {
  await navigator.clipboard.writeText(text);
  const original = btn.textContent;
  btn.textContent = "Kopiert!";
  setTimeout(() => (btn.textContent = original), 1200);
}

function route() {
  const hash = window.location.hash.slice(1) || "/";
  const parts = hash.split("/").filter(Boolean);
  if (parts.length === 0) return renderList();
  if (parts[0] === "link" && parts[1]) return renderDetail(parts[1]);
  if (parts[0] === "pixels") return renderPixelList();
  if (parts[0] === "pixel" && parts[1]) return renderPixelDetail(parts[1]);
  if (parts[0] === "campaigns") return renderCampaignList();
  if (parts[0] === "campaign" && parts[1]) return renderCampaignDetail(parts[1]);
  view.innerHTML = `<div class="go-card"><p class="muted">Seite nicht gefunden.</p></div>`;
}
window.addEventListener("hashchange", route);

// --- Liste ---

async function renderList() {
  view.innerHTML = `
    <div class="go-card">
      <div class="view-header">
        <h1>Kurzlinks</h1>
        <div class="view-header-actions">
          <a href="#/pixels" class="btn btn-ghost">Tracking-Pixel (E-Mail-Öffnungen)</a>
          <a href="#/campaigns" class="btn btn-ghost">Kampagnen</a>
          <button type="button" class="btn btn-primary" id="new-link-btn">+ Neuer Link</button>
        </div>
      </div>
      <p class="muted">Links erstellen, Klicks/Conversions verfolgen, QR-Codes erzeugen.</p>
      <div id="create-form" class="hidden"></div>
      <div id="create-result"></div>

      <h2 class="list-heading">Aktive Links</h2>
      <div id="link-list"><p class="muted">Lade …</p></div>
    </div>
  `;
  document.getElementById("new-link-btn").addEventListener("click", showCreateForm);
  await reloadList();
}

async function showCreateForm() {
  const el = document.getElementById("create-form");
  el.classList.remove("hidden");
  document.getElementById("new-link-btn").classList.add("hidden");
  const { items: campaigns } = await fetch("/api/campaigns").then((r) => r.json());
  el.innerHTML = `
    <div class="create-fields">
      <label for="f-target">Ziel-URL</label>
      <input type="url" id="f-target" placeholder="https://example.com/aktion">

      <label for="f-title">Titel (optional)</label>
      <input type="text" id="f-title" placeholder="z.B. Sommer-Kampagne 2026">

      <label for="f-code">Eigener Code (optional)</label>
      <input type="text" id="f-code" placeholder="wird sonst zufällig erzeugt">

      <label for="f-campaign">Kampagne <span class="muted">(optional, gruppiert mit anderen Links/Pixeln)</span></label>
      <select id="f-campaign">
        <option value="">— keine —</option>
        ${campaigns.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}
      </select>

      <details>
        <summary>UTM-Parameter (optional)</summary>
        <label for="f-utm-source">Source</label>
        <input type="text" id="f-utm-source" placeholder="z.B. newsletter">
        <label for="f-utm-medium">Medium</label>
        <input type="text" id="f-utm-medium" placeholder="z.B. email">
        <label for="f-utm-campaign">Campaign</label>
        <input type="text" id="f-utm-campaign" placeholder="z.B. sommer-2026">
      </details>

      <label class="checkbox-row-single"><input type="checkbox" id="f-gps"> Präzisen Standort abfragen (mit Einwilligungs-Hinweis vor der Weiterleitung)</label>

      <label for="f-expires">Läuft ab am (optional)</label>
      <input type="datetime-local" id="f-expires">

      <div class="create-actions">
        <button type="button" class="btn btn-ghost" id="cancel-create-btn">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="confirm-create-btn">Link erstellen</button>
      </div>
    </div>
  `;
  document.getElementById("cancel-create-btn").addEventListener("click", hideCreateForm);
  document.getElementById("confirm-create-btn").addEventListener("click", submitCreate);
}

function hideCreateForm() {
  document.getElementById("create-form").classList.add("hidden");
  document.getElementById("create-form").innerHTML = "";
  document.getElementById("new-link-btn").classList.remove("hidden");
}

async function submitCreate() {
  const btn = document.getElementById("confirm-create-btn");
  const resultEl = document.getElementById("create-result");
  const expiresVal = document.getElementById("f-expires").value;
  const body = {
    target_url: document.getElementById("f-target").value.trim(),
    title: document.getElementById("f-title").value.trim(),
    custom_code: document.getElementById("f-code").value.trim(),
    utm_source: document.getElementById("f-utm-source").value.trim(),
    utm_medium: document.getElementById("f-utm-medium").value.trim(),
    utm_campaign: document.getElementById("f-utm-campaign").value.trim(),
    gps_enabled: document.getElementById("f-gps").checked,
    expires_at: expiresVal ? new Date(expiresVal).toISOString() : null,
    campaign_id: document.getElementById("f-campaign").value || null,
  };
  btn.disabled = true;
  resultEl.innerHTML = "";
  try {
    const res = await fetch("/api/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
    hideCreateForm();
    resultEl.innerHTML = `
      <div class="create-success">
        <p class="muted">Link erstellt:</p>
        <div class="link-copy-row">
          <input type="text" readonly value="${escapeHtml(data.item.short_url)}" id="new-link-input">
          <button type="button" class="btn btn-primary" id="copy-new-link-btn">Kopieren</button>
        </div>
      </div>
    `;
    document.getElementById("copy-new-link-btn").addEventListener("click", (ev) => {
      copyToClipboard(document.getElementById("new-link-input").value, ev.target);
    });
    reloadList();
  } catch (err) {
    resultEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
  } finally {
    btn.disabled = false;
  }
}

async function reloadList() {
  const el = document.getElementById("link-list");
  const res = await fetch("/api/links");
  const { items } = await res.json();
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Noch keine Links erstellt.</p>`;
    return;
  }
  el.innerHTML = items
    .map(
      (l) => `
    <a class="link-row" href="#/link/${l.id}">
      <div class="link-row-main">
        <div class="link-row-code">${escapeHtml(l.short_code)}${l.title ? " · " + escapeHtml(l.title) : ""}</div>
        <div class="muted link-row-target">${escapeHtml(l.target_url)}</div>
      </div>
      <div class="link-row-stats">
        <span>${clickCountText(l.click_count)}</span>
        <span class="muted">${l.unique_count} unique</span>
      </div>
    </a>`
    )
    .join("");
}

// --- Detail ---

async function renderDetail(id) {
  view.innerHTML = `<div class="go-card"><p class="muted">Lade …</p></div>`;
  const res = await fetch(`/api/links/${id}`);
  if (!res.ok) {
    view.innerHTML = `<div class="go-card"><p class="muted">Link nicht gefunden.</p><a href="#/" class="btn btn-ghost">← Zurück</a></div>`;
    return;
  }
  const { item, stats } = await res.json();

  const maxDay = Math.max(1, ...stats.by_day.map((d) => d.clicks));
  const dayBars = stats.by_day
    .map((d) => `<div class="bar" style="height:${Math.round((d.clicks / maxDay) * 60) + 4}px" title="${new Date(d.day).toLocaleDateString("de-DE")}: ${d.clicks} Klicks"></div>`)
    .join("");

  const countryRows = stats.by_country.map((c) => `<div class="stat-row"><span>${escapeHtml(c.country)}</span><span>${c.clicks}</span></div>`).join("") || `<p class="muted">Keine Daten.</p>`;
  const utmRows = stats.by_utm_source.map((u) => `<div class="stat-row"><span>${escapeHtml(u.utm_source)}</span><span>${u.clicks}</span></div>`).join("") || `<p class="muted">Keine Daten.</p>`;
  const browserRows = stats.by_browser.map((b) => `<div class="stat-row"><span>${escapeHtml(b.browser)}</span><span>${b.clicks}</span></div>`).join("") || `<p class="muted">Keine Daten.</p>`;
  const osRows = stats.by_os.map((o) => `<div class="stat-row"><span>${escapeHtml(o.os)}</span><span>${o.clicks}</span></div>`).join("") || `<p class="muted">Keine Daten.</p>`;

  const snippet = `<script src="https://go.emha.app/pixel.js"><\/script>\n<script>goTrack({ value: 49.90 })<\/script>`;

  view.innerHTML = `
    <div class="go-card">
      <a href="#/" class="btn btn-ghost back-link">← Alle Links</a>
      <h1>${escapeHtml(item.title || item.short_code)}</h1>

      <div class="link-copy-row">
        <input type="text" readonly value="${escapeHtml(item.short_url)}" id="detail-link-input">
        <button type="button" class="btn btn-ghost" id="copy-link-btn">Kopieren</button>
      </div>
      <p class="muted target-line">→ ${escapeHtml(item.target_url)}</p>

      <div class="stat-grid">
        <div class="stat-tile"><div class="stat-num">${stats.clicks}</div><div class="muted">Klicks</div></div>
        <div class="stat-tile"><div class="stat-num">${stats.unique_visitors}</div><div class="muted">Unique Visitors</div></div>
        <div class="stat-tile"><div class="stat-num">${stats.conversions.count}</div><div class="muted">Conversions</div></div>
        <div class="stat-tile"><div class="stat-num">${stats.conversions.total_value ? stats.conversions.total_value.toFixed(2) : "0"}</div><div class="muted">Wert gesamt</div></div>
      </div>

      <h3>Klicks (30 Tage)</h3>
      <div class="bar-chart">${dayBars || `<p class="muted">Noch keine Klicks.</p>`}</div>

      <div class="stat-columns">
        <div>
          <h3>Länder</h3>
          ${countryRows}
        </div>
        <div>
          <h3>UTM-Source</h3>
          ${utmRows}
        </div>
        <div>
          <h3>Browser</h3>
          ${browserRows}
        </div>
        <div>
          <h3>Betriebssystem</h3>
          ${osRows}
        </div>
      </div>

      <h3>QR-Code</h3>
      <img src="/api/links/${item.id}/qr.png" alt="QR-Code für ${escapeHtml(item.short_url)}" class="qr-image">
      <a href="/api/links/${item.id}/qr.png" download="${escapeHtml(item.short_code)}-qr.png" class="btn btn-ghost">QR herunterladen</a>

      <h3>Conversion-Tracking</h3>
      <p class="muted">Auf der Zielseite (z.B. Danke-Seite) einbinden, um Conversions diesem Link zuzuordnen:</p>
      <pre class="code-block">${escapeHtml(snippet)}</pre>
      <button type="button" class="btn btn-ghost" id="copy-snippet-btn">Snippet kopieren</button>

      <div class="danger-zone">
        <button type="button" class="btn btn-ghost" id="archive-btn">Archivieren</button>
        <button type="button" class="btn btn-ghost" id="delete-btn" style="color:var(--danger);">Löschen</button>
      </div>
    </div>
  `;

  document.getElementById("copy-link-btn").addEventListener("click", (ev) => copyToClipboard(item.short_url, ev.target));
  document.getElementById("copy-snippet-btn").addEventListener("click", (ev) => copyToClipboard(snippet, ev.target));
  document.getElementById("archive-btn").addEventListener("click", async () => {
    if (!confirm("Diesen Link archivieren? Er funktioniert danach nicht mehr.")) return;
    await fetch(`/api/links/${item.id}/archive`, { method: "POST" });
    window.location.hash = "#/";
  });
  document.getElementById("delete-btn").addEventListener("click", async () => {
    if (!confirm("Diesen Link endgültig löschen? Das kann nicht rückgängig gemacht werden.")) return;
    await fetch(`/api/links/${item.id}`, { method: "DELETE" });
    window.location.hash = "#/";
  });
}

// --- Tracking-Pixel Liste ---

async function renderPixelList() {
  view.innerHTML = `
    <div class="go-card">
      <a href="#/" class="btn btn-ghost back-link">← Alle Links</a>
      <h1>Tracking-Pixel</h1>
      <p class="muted">Ein unsichtbares 1×1-Bild für E-Mails — meldet, wenn eine Nachricht geöffnet wurde (nur wenn der E-Mail-Client Bilder lädt).</p>

      <button type="button" class="btn btn-primary" id="new-pixel-btn">+ Neuer Pixel</button>
      <div id="create-pixel-form" class="hidden"></div>
      <div id="create-pixel-result"></div>

      <h2 class="list-heading">Aktive Pixel</h2>
      <div id="pixel-list"><p class="muted">Lade …</p></div>
    </div>
  `;
  document.getElementById("new-pixel-btn").addEventListener("click", async () => {
    const el = document.getElementById("create-pixel-form");
    el.classList.remove("hidden");
    document.getElementById("new-pixel-btn").classList.add("hidden");
    const { items: campaigns } = await fetch("/api/campaigns").then((r) => r.json());
    el.innerHTML = `
      <div class="create-fields">
        <label for="f-pixel-name">Name (z.B. Newsletter September)</label>
        <input type="text" id="f-pixel-name" placeholder="z.B. Newsletter September 2026">
        <label for="f-pixel-campaign">Kampagne <span class="muted">(optional)</span></label>
        <select id="f-pixel-campaign">
          <option value="">— keine —</option>
          ${campaigns.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}
        </select>
        <div class="create-actions">
          <button type="button" class="btn btn-ghost" id="cancel-pixel-btn">Abbrechen</button>
          <button type="button" class="btn btn-primary" id="confirm-pixel-btn">Pixel erstellen</button>
        </div>
      </div>
    `;
    document.getElementById("cancel-pixel-btn").addEventListener("click", () => {
      el.classList.add("hidden");
      el.innerHTML = "";
      document.getElementById("new-pixel-btn").classList.remove("hidden");
    });
    document.getElementById("confirm-pixel-btn").addEventListener("click", async () => {
      const btn = document.getElementById("confirm-pixel-btn");
      const resultEl = document.getElementById("create-pixel-result");
      const name = document.getElementById("f-pixel-name").value.trim();
      if (!name) return;
      btn.disabled = true;
      try {
        const campaignId = document.getElementById("f-pixel-campaign").value || null;
        const res = await fetch("/api/pixels", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, campaign_id: campaignId }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
        el.classList.add("hidden");
        el.innerHTML = "";
        document.getElementById("new-pixel-btn").classList.remove("hidden");
        const snippet = `<img src="${data.item.pixel_url}" width="1" height="1" alt="" style="display:none">`;
        resultEl.innerHTML = `
          <div class="create-success">
            <p class="muted">Pixel erstellt — dieses HTML-Snippet ans Ende der E-Mail einfügen:</p>
            <pre class="code-block">${escapeHtml(snippet)}</pre>
            <button type="button" class="btn btn-ghost" id="copy-pixel-snippet-btn">Snippet kopieren</button>
          </div>
        `;
        document.getElementById("copy-pixel-snippet-btn").addEventListener("click", (ev) => copyToClipboard(snippet, ev.target));
        reloadPixelList();
      } catch (err) {
        document.getElementById("create-pixel-result").innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      } finally {
        btn.disabled = false;
      }
    });
  });
  await reloadPixelList();
}

async function reloadPixelList() {
  const el = document.getElementById("pixel-list");
  const res = await fetch("/api/pixels");
  const { items } = await res.json();
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Noch keine Tracking-Pixel erstellt.</p>`;
    return;
  }
  el.innerHTML = items
    .map(
      (p) => `
    <a class="link-row" href="#/pixel/${p.id}">
      <div class="link-row-main">
        <div class="link-row-code">${escapeHtml(p.name)}</div>
        <div class="muted link-row-target">erstellt ${formatDate(p.created_at)} von ${escapeHtml(p.created_by)}</div>
      </div>
      <div class="link-row-stats">
        <span>${p.open_count} Öffnungen</span>
        <span class="muted">${p.unique_count} unique</span>
      </div>
    </a>`
    )
    .join("");
}

async function renderPixelDetail(id) {
  view.innerHTML = `<div class="go-card"><p class="muted">Lade …</p></div>`;
  const res = await fetch(`/api/pixels/${id}`);
  if (!res.ok) {
    view.innerHTML = `<div class="go-card"><p class="muted">Pixel nicht gefunden.</p><a href="#/pixels" class="btn btn-ghost">← Zurück</a></div>`;
    return;
  }
  const { item, stats } = await res.json();

  const maxDay = Math.max(1, ...stats.by_day.map((d) => d.opens));
  const dayBars = stats.by_day
    .map((d) => `<div class="bar" style="height:${Math.round((d.opens / maxDay) * 60) + 4}px" title="${new Date(d.day).toLocaleDateString("de-DE")}: ${d.opens} Öffnungen"></div>`)
    .join("");
  const countryRows = stats.by_country.map((c) => `<div class="stat-row"><span>${escapeHtml(c.country)}</span><span>${c.opens}</span></div>`).join("") || `<p class="muted">Keine Daten.</p>`;
  const browserRows = stats.by_browser.map((b) => `<div class="stat-row"><span>${escapeHtml(b.browser)}</span><span>${b.opens}</span></div>`).join("") || `<p class="muted">Keine Daten.</p>`;
  const osRows = stats.by_os.map((o) => `<div class="stat-row"><span>${escapeHtml(o.os)}</span><span>${o.opens}</span></div>`).join("") || `<p class="muted">Keine Daten.</p>`;
  const snippet = `<img src="${item.pixel_url}" width="1" height="1" alt="" style="display:none">`;

  view.innerHTML = `
    <div class="go-card">
      <a href="#/pixels" class="btn btn-ghost back-link">← Alle Pixel</a>
      <h1>${escapeHtml(item.name)}</h1>

      <div class="stat-grid">
        <div class="stat-tile"><div class="stat-num">${stats.opens}</div><div class="muted">Öffnungen</div></div>
        <div class="stat-tile"><div class="stat-num">${stats.unique_opens}</div><div class="muted">Unique Opens</div></div>
      </div>

      <h3>Öffnungen (30 Tage)</h3>
      <div class="bar-chart">${dayBars || `<p class="muted">Noch keine Öffnungen.</p>`}</div>

      <div class="stat-columns">
        <div><h3>Länder</h3>${countryRows}</div>
        <div><h3>Browser</h3>${browserRows}</div>
        <div><h3>Betriebssystem</h3>${osRows}</div>
      </div>

      <h3>HTML-Snippet</h3>
      <p class="muted">Ans Ende der E-Mail einfügen:</p>
      <pre class="code-block">${escapeHtml(snippet)}</pre>
      <button type="button" class="btn btn-ghost" id="copy-pixel-snippet-btn">Snippet kopieren</button>

      <div class="danger-zone">
        <button type="button" class="btn btn-ghost" id="archive-pixel-btn">Archivieren</button>
        <button type="button" class="btn btn-ghost" id="delete-pixel-btn" style="color:var(--danger);">Löschen</button>
      </div>
    </div>
  `;
  document.getElementById("copy-pixel-snippet-btn").addEventListener("click", (ev) => copyToClipboard(snippet, ev.target));
  document.getElementById("archive-pixel-btn").addEventListener("click", async () => {
    if (!confirm("Diesen Pixel archivieren? Er zeichnet danach keine neuen Öffnungen mehr auf.")) return;
    await fetch(`/api/pixels/${item.id}/archive`, { method: "POST" });
    window.location.hash = "#/pixels";
  });
  document.getElementById("delete-pixel-btn").addEventListener("click", async () => {
    if (!confirm("Diesen Pixel endgültig löschen? Das kann nicht rückgängig gemacht werden.")) return;
    await fetch(`/api/pixels/${item.id}`, { method: "DELETE" });
    window.location.hash = "#/pixels";
  });
}

// --- Kampagnen ---

async function renderCampaignList() {
  view.innerHTML = `
    <div class="go-card">
      <a href="#/" class="btn btn-ghost back-link">← Alle Links</a>
      <h1>Kampagnen</h1>
      <p class="muted">Gruppiert mehrere Links und/oder Tracking-Pixel aus einer Aktion (z.B. E-Mail + Link), damit die Zahlen zusammen ausgewertet werden können.</p>

      <button type="button" class="btn btn-primary" id="new-campaign-btn">+ Neue Kampagne</button>
      <div id="create-campaign-form" class="hidden"></div>
      <div id="create-campaign-result"></div>

      <h2 class="list-heading">Kampagnen</h2>
      <div id="campaign-list"><p class="muted">Lade …</p></div>
    </div>
  `;
  document.getElementById("new-campaign-btn").addEventListener("click", () => {
    const el = document.getElementById("create-campaign-form");
    el.classList.remove("hidden");
    document.getElementById("new-campaign-btn").classList.add("hidden");
    el.innerHTML = `
      <div class="create-fields">
        <label for="f-campaign-name">Name</label>
        <input type="text" id="f-campaign-name" placeholder="z.B. Sommer-Aktion 2026">
        <div class="create-actions">
          <button type="button" class="btn btn-ghost" id="cancel-campaign-btn">Abbrechen</button>
          <button type="button" class="btn btn-primary" id="confirm-campaign-btn">Anlegen</button>
        </div>
      </div>
    `;
    document.getElementById("cancel-campaign-btn").addEventListener("click", () => {
      el.classList.add("hidden");
      el.innerHTML = "";
      document.getElementById("new-campaign-btn").classList.remove("hidden");
    });
    document.getElementById("confirm-campaign-btn").addEventListener("click", async () => {
      const btn = document.getElementById("confirm-campaign-btn");
      const name = document.getElementById("f-campaign-name").value.trim();
      if (!name) return;
      btn.disabled = true;
      try {
        const res = await fetch("/api/campaigns", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
        el.classList.add("hidden");
        el.innerHTML = "";
        document.getElementById("new-campaign-btn").classList.remove("hidden");
        reloadCampaignList();
      } catch (err) {
        document.getElementById("create-campaign-result").innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      } finally {
        btn.disabled = false;
      }
    });
  });
  await reloadCampaignList();
}

async function reloadCampaignList() {
  const el = document.getElementById("campaign-list");
  const res = await fetch("/api/campaigns");
  const { items } = await res.json();
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Noch keine Kampagnen erstellt.</p>`;
    return;
  }
  el.innerHTML = items
    .map(
      (c) => `
    <a class="link-row" href="#/campaign/${c.id}">
      <div class="link-row-main">
        <div class="link-row-code">${escapeHtml(c.name)}</div>
        <div class="muted link-row-target">erstellt ${formatDate(c.created_at)} von ${escapeHtml(c.created_by)}</div>
      </div>
      <div class="link-row-stats">
        <span>${clickCountText(c.click_count)}</span>
        <span class="muted">${c.open_count} Öffnungen</span>
      </div>
    </a>`
    )
    .join("");
}

async function renderCampaignDetail(id) {
  view.innerHTML = `<div class="go-card"><p class="muted">Lade …</p></div>`;
  const res = await fetch(`/api/campaigns/${id}`);
  if (!res.ok) {
    view.innerHTML = `<div class="go-card"><p class="muted">Kampagne nicht gefunden.</p><a href="#/campaigns" class="btn btn-ghost">← Zurück</a></div>`;
    return;
  }
  const { item, links, pixels } = await res.json();
  const totalClicks = links.reduce((sum, l) => sum + l.click_count, 0);
  const totalOpens = pixels.reduce((sum, p) => sum + p.open_count, 0);

  view.innerHTML = `
    <div class="go-card">
      <a href="#/campaigns" class="btn btn-ghost back-link">← Alle Kampagnen</a>
      <h1>${escapeHtml(item.name)}</h1>

      <div class="stat-grid">
        <div class="stat-tile"><div class="stat-num">${totalClicks}</div><div class="muted">Klicks (alle Links)</div></div>
        <div class="stat-tile"><div class="stat-num">${totalOpens}</div><div class="muted">Öffnungen (alle Pixel)</div></div>
      </div>

      <h3>Links (${links.length})</h3>
      ${
        links.length === 0
          ? `<p class="muted">Keine Links in dieser Kampagne.</p>`
          : links
              .map(
                (l) => `
        <a class="link-row" href="#/link/${l.id}">
          <div class="link-row-main">
            <div class="link-row-code">${escapeHtml(l.short_code)}${l.title ? " · " + escapeHtml(l.title) : ""}</div>
            <div class="muted link-row-target">${escapeHtml(l.target_url)}</div>
          </div>
          <div class="link-row-stats"><span>${clickCountText(l.click_count)}</span></div>
        </a>`
              )
              .join("")
      }

      <h3>Tracking-Pixel (${pixels.length})</h3>
      ${
        pixels.length === 0
          ? `<p class="muted">Keine Pixel in dieser Kampagne.</p>`
          : pixels
              .map(
                (p) => `
        <a class="link-row" href="#/pixel/${p.id}">
          <div class="link-row-main">
            <div class="link-row-code">${escapeHtml(p.name)}</div>
          </div>
          <div class="link-row-stats"><span>${p.open_count} Öffnungen</span></div>
        </a>`
              )
              .join("")
      }

      <div class="danger-zone">
        <button type="button" class="btn btn-ghost" id="delete-campaign-btn" style="color:var(--danger);">Kampagne löschen</button>
      </div>
    </div>
  `;
  document.getElementById("delete-campaign-btn").addEventListener("click", async () => {
    if (!confirm("Diese Kampagne löschen? Die zugehörigen Links/Pixel bleiben bestehen, verlieren nur die Zuordnung.")) return;
    await fetch(`/api/campaigns/${item.id}`, { method: "DELETE" });
    window.location.hash = "#/campaigns";
  });
}

route();
