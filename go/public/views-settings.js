// Settings: IP retention + privacy text.
(function () {
  const g = window.go;
  const esc = g.escapeHtml;

  window.renderSettings = async function () {
    g.view.innerHTML = `${g.pageHead("Einstellungen", { active: "settings" })}<div class="card"><div id="d"><p class="muted">Lade …</p></div></div>`;
    let s;
    try {
      s = await g.api("GET", "/api/settings");
    } catch (e) {
      document.getElementById("d").innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      return;
    }
    const opts = [["0", "Unbegrenzt (Standard)"], ["30", "Nach 30 Tagen"], ["90", "Nach 90 Tagen"], ["365", "Nach 365 Tagen"]];
    // Nur Administratoren dürfen speichern (der Server prüft es ebenfalls) — alle anderen sehen die
    // Werte schreibgeschützt mit Hinweis.
    const ro = s.can_edit ? "" : " disabled";
    document.getElementById("d").innerHTML = `
      <div class="create-fields">
        <label for="s-retention">Roh-IP-Adressen löschen</label>
        <select id="s-retention"${ro}>${opts.map(([v, l]) => `<option value="${v}" ${s.ip_retention_days === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <p class="muted">Leert bei älteren Treffern die rohe IP, exakte und GPS-Koordinaten sowie die Geräte-Merkmale des Browsers, dazu die IP-Adressen der Besucher. Land, Stadt, Provider, Browser und Betriebssystem bleiben für die Auswertung erhalten.</p>
        <label for="s-privacy">Datenschutztext (öffentlich unter /datenschutz)</label>
        <textarea id="s-privacy" rows="8"${ro}>${esc(s.privacy_text || "")}</textarea>
        ${s.can_edit ? `<div class="create-actions"><button type="button" class="btn btn-primary" id="s-save">Speichern</button></div>` : `<p class="muted">Ändern erfordert das Recht „Einstellungen ändern“ (Einstellungen → Rollen).</p>`}
        <div id="s-result"></div>
      </div>`;
    document.getElementById("s-save")?.addEventListener("click", async () => {
      try {
        await g.api("PUT", "/api/settings", { ip_retention_days: document.getElementById("s-retention").value, privacy_text: document.getElementById("s-privacy").value });
        document.getElementById("s-result").innerHTML = `<p class="muted">Gespeichert.</p>`;
      } catch (e) {
        document.getElementById("s-result").innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      }
    });
  };
})();
