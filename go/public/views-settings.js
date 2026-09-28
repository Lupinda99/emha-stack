// Settings: Aufbewahrung (Rohdaten leeren, Treffer löschen) + Datenschutztext.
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
    // Re-Audit R3 G-R1: 90 Tage ist die Vorgabe; „unbegrenzt“ bleibt wählbar, aber nicht empfohlen.
    const opts = [["0", "Unbegrenzt (nicht empfohlen)"], ["30", "Nach 30 Tagen"], ["90", "Nach 90 Tagen (Standard)"], ["365", "Nach 365 Tagen"]];
    const delOpts = [["0", "Nie (Standard)"], ["365", "Nach 1 Jahr"], ["730", "Nach 2 Jahren"], ["1095", "Nach 3 Jahren"]];
    const hint = s.retention_hint
      ? `<div class="callout callout-warn settings-hint"><strong>! Aufbewahrung ist aus.</strong> Rohdaten wie IP-Adressen, Geräte-Merkmale und die Auswertung je Mailing-Empfänger bleiben unbegrenzt gespeichert. Empfohlen sind 90 Tage — neue Installationen starten damit.${s.can_edit ? ` <button type="button" class="btn btn-sm" id="s-apply-default">90 Tage übernehmen</button>` : ""}</div>`
      : "";
    // Nur Administratoren dürfen speichern (der Server prüft es ebenfalls) — alle anderen sehen die
    // Werte schreibgeschützt mit Hinweis.
    const ro = s.can_edit ? "" : " disabled";
    document.getElementById("d").innerHTML = `
      <div class="create-fields">
        ${hint}
        <label for="s-retention">Personenbezogene Rohdaten leeren</label>
        <select id="s-retention"${ro}>${opts.map(([v, l]) => `<option value="${v}" ${s.ip_retention_days === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <p class="muted">Leert bei älteren Treffern die rohe IP, exakte und GPS-Koordinaten, die Geräte-Merkmale des Browsers, den User-Agent und den Seitenverlauf und kürzt Herkunfts- und Seitenadressen auf Adresse ohne Parameter. Die IP-Adressen der Besucher werden geleert, Besucher ohne Treffer gelöscht. Mailing-Empfänger werden pseudonymisiert: Öffnungen und Klicks bleiben je Mailing zählbar, aber nicht mehr je E-Mail-Adresse. Land, Stadt, Provider, Browser und Betriebssystem bleiben für die Auswertung erhalten.</p>
        <label for="s-delete">Treffer ganz löschen</label>
        <select id="s-delete"${ro}>${delOpts.map(([v, l]) => `<option value="${v}" ${(s.hit_delete_days || "0") === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <p class="muted">Löscht ältere Treffer vollständig — die Statistik für diesen Zeitraum fehlt danach. Treffer mit Conversion bleiben anonymisiert erhalten (ohne Rohdaten, Besucher, Mailing-Empfänger und Token), damit Conversions in Statistik und Berichten weiter zählen.</p>
        <label for="s-privacy">Datenschutztext (öffentlich unter /datenschutz)</label>
        <textarea id="s-privacy" rows="8"${ro}>${esc(s.privacy_text || "")}</textarea>
        ${s.can_edit ? `<div class="create-actions"><button type="button" class="btn btn-primary" id="s-save">Speichern</button></div>` : `<p class="muted">Ändern erfordert das Recht „Einstellungen ändern“ (Einstellungen → Rollen).</p>`}
        <div id="s-result"></div>
      </div>`;
    document.getElementById("s-apply-default")?.addEventListener("click", async () => {
      try {
        await g.api("PUT", "/api/settings", { ip_retention_days: s.retention_default || "90" });
        window.renderSettings();
      } catch (e) {
        document.getElementById("s-result").innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      }
    });
    document.getElementById("s-save")?.addEventListener("click", async () => {
      try {
        await g.api("PUT", "/api/settings", {
          ip_retention_days: document.getElementById("s-retention").value,
          hit_delete_days: document.getElementById("s-delete").value,
          privacy_text: document.getElementById("s-privacy").value,
        });
        window.stackDialog.notice("✓ Gespeichert");
        document.getElementById("s-result").innerHTML = "";
      } catch (e) {
        document.getElementById("s-result").innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      }
    });
  };
})();
