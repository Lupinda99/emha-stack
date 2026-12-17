// Campaigns: list + detail aggregating all carrier types.
(function () {
  const g = window.go;
  const esc = g.escapeHtml;
  const NAV = { link: "link", pixel: "pixel", image: "image", file: "file", site: "site" };

  window.renderCampaignList = async function (customerCentralId) {
    // Mit Kundenfilter gibt es den Bericht über alle Träger dieses Kunden (G-5).
    const reportBtn = customerCentralId ? `<a class="btn btn-secondary" href="#/report?customer=${encodeURIComponent(customerCentralId)}" data-perm="go.statistiken">Kundenbericht</a>` : "";
    g.view.innerHTML = `${g.pageHead("Kampagnen", { active: "campaigns", actions: `${reportBtn}<button type="button" class="btn btn-primary" id="new-btn" data-shortcut="new" data-perm="go.links">${stackIcon("plus")} Neue Kampagne</button>` })}<div class="card">
      <p class="muted">Gruppiert Links, Pixel, Bilder, Dateien, Websites und Mailings einer Aktion für gemeinsame Auswertung.</p>
      ${customerCentralId ? `<p class="muted">Gefiltert nach Kunde · <a href="#/campaigns">Filter aufheben</a></p>` : ""}
      <div class="filter-bar"><label class="check"><input type="checkbox" id="show-inactive"${customerCentralId ? " checked disabled" : ""}> Inaktive Kunden</label></div>
      <div id="create-slot"></div>
      <div id="list">${stackText.loadingHtml()}</div></div>`;
    document.getElementById("new-btn").addEventListener("click", () => {
      const slot = document.getElementById("create-slot");
      slot.innerHTML = `<div class="create-fields"><label for="c-name">Name</label><input type="text" id="c-name"><div class="create-actions"><button type="button" class="btn btn-ghost" id="c-cancel">Abbrechen</button><button type="button" class="btn btn-primary" id="c-save">Anlegen</button></div></div>`;
      document.getElementById("c-cancel").addEventListener("click", () => (slot.innerHTML = ""));
      document.getElementById("c-save").addEventListener("click", async () => {
        try {
          await g.api("POST", "/api/campaigns", { name: document.getElementById("c-name").value.trim() });
          slot.innerHTML = "";
          reload(customerCentralId);
        } catch (e) {
          stackDialog.fieldError(slot, e.message);
        }
      });
    });
    document.getElementById("show-inactive").addEventListener("change", () => reload(customerCentralId));
    await reload(customerCentralId);
  };

  async function reload(customerCentralId) {
    const params = new URLSearchParams();
    if (customerCentralId) params.set("customer_central_id", customerCentralId);
    const toggle = document.getElementById("show-inactive");
    if (toggle && toggle.checked) params.set("inactive", "1");
    const qs = params.toString() ? `?${params}` : "";
    const { items } = await g.api("GET", `/api/campaigns${qs}`);
    document.getElementById("list").innerHTML = items.length
      ? items.map((c) => `<a class="link-row" href="#/campaign/${c.id}"><div class="link-row-main"><div class="link-row-code is-text">${esc(c.name)}</div><div class="muted link-row-target">erstellt ${g.formatDate(c.created_at)}</div></div><div class="link-row-stats"><span>${g.fmtNum(c.hit_count)} Treffer</span></div></a>`).join("")
      : `<p class="muted">Noch keine Kampagnen.</p>`;
  }

  window.renderCampaignDetail = async function (id) {
    g.view.innerHTML = `${g.pageHead("Kampagne", { active: "campaigns", crumb: '<a href="#/campaigns">Kampagnen</a>' })}<div class="card"><a href="#/campaigns" class="btn btn-ghost back-link">← Kampagnen</a><div id="d">${stackText.loadingHtml()}</div></div>`;
    let data;
    try {
      data = await g.api("GET", `/api/campaigns/${id}`);
    } catch {
      document.getElementById("d").innerHTML = `<p class="muted">Nicht gefunden.</p>`;
      return;
    }
    g.setDocTitle(data.item.name);
    let sections = "";
    for (const [type, group] of Object.entries(data.carriers)) {
      if (!group.items.length) continue;
      sections += `<h3>${esc(group.label)} (${group.items.length})</h3>` + group.items
        .map((it) => `<a class="link-row" href="#/${NAV[type]}/${it.id}"><div class="link-row-main"><div class="link-row-code${type === "link" ? "" : " is-text"}">${esc(type === "link" ? it.short_code : it.name)}</div></div><div class="link-row-stats"><span>${g.fmtNum(it.hit_count)} Treffer</span></div></a>`)
        .join("");
    }
    if (data.mailings.length) sections += `<h3>Mailings (${data.mailings.length})</h3>` + data.mailings.map((m) => `<a class="link-row" href="#/mailing/${m.id}"><div class="link-row-main"><div class="link-row-code is-text">${esc(m.name)}</div></div></a>`).join("");
    document.getElementById("d").innerHTML = `<div class="toolbar"><h2>${esc(data.item.name)}</h2><a class="btn btn-secondary" href="#/report?campaign=${encodeURIComponent(id)}" data-perm="go.statistiken">Bericht</a></div>${sections || `<p class="muted">Noch nichts zugeordnet.</p>`}
      <div class="danger-zone"><button type="button" class="btn btn-danger" id="delete-btn" data-perm="go.links">Kampagne löschen</button></div>`;
    document.getElementById("delete-btn").addEventListener("click", async () => {
      if (!await stackDialog.confirm("Kampagne löschen? Zugeordnete Träger bleiben bestehen.")) return;
      await g.api("DELETE", `/api/campaigns/${id}`);
      window.location.hash = "#/campaigns";
    });
  };
})();
