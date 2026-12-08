// settings — Reiter „Microsoft 365": die mandantenfähige App-Registrierung des IT-Betriebs und je
// Kunde der verbundene Tenant (Admin-Consent). Geladen von app.js wie roles.js; stellt
// window.settingsM365.render(container, ctx, rest) bereit. `rest` ist der Hash-Rest nach #/m365/
// (Rücksprung von Microsoft: verbunden/<id>, pruefen/<id>, fehler/<code>[/<id>]).
(function () {
  "use strict";

  const ERRORS = {
    "kein-admin": "Der Rücksprung von Microsoft kam ohne Administratorsitzung an. Bitte als Administrator anmelden und „Verbindung prüfen“ bzw. die Tenant-ID eintragen.",
    "state-ungueltig": "Der Rücksprung von Microsoft war unvollständig. Bitte einen neuen Link erzeugen.",
    "state-unbekannt": "Dieser Link ist unbekannt. Bitte einen neuen Link erzeugen.",
    "state-verbraucht": "Dieser Link wurde bereits benutzt. Bitte einen neuen Link erzeugen.",
    "state-abgelaufen": "Dieser Link ist abgelaufen (72 Stunden). Bitte einen neuen Link erzeugen.",
    abgelehnt: "Die Zustimmung wurde bei Microsoft nicht erteilt (abgebrochen oder ohne Berechtigung). Der Kunden-Admin braucht die Rolle „Globaler Administrator“ oder „Privilegierter Rollenadministrator“.",
    "tenant-fehlt": "Microsoft hat keine Tenant-ID zurückgegeben.",
    "keine-zustimmung": "Microsoft meldet keine Administratorzustimmung.",
    "tenant-vergeben": "Dieser Tenant ist bereits einem anderen Kunden zugeordnet.",
    "tenant-verbunden": "Für diesen Kunden ist bereits ein anderer Tenant verbunden. Erst „Verbindung trennen“, dann neu verbinden.",
    "state-fremder-browser": "Der Rücksprung kam in einem anderen Browser an als dem, in dem der Link erzeugt wurde. Bitte im selben Browser öffnen oder die Tenant-ID von Hand eintragen.",
    "state-fremder-nutzer": "Der Link wurde von einem anderen Administrator erzeugt. Bitte selbst einen neuen Link erzeugen.",
  };

  function render(container, ctx, rest) {
    const { api, escapeHtml: esc, toast, fmtDate, secretField, showFieldErrors } = ctx;
    let data = null;
    let consentPanel = null; // { centralId, name, url, expiresAt }

    function statusBadge(t) {
      if (!t.tenantId) return '<span class="badge badge-warn">– Wartet auf Zustimmung</span>';
      if (t.consentState === "granted" && !t.lastError) return '<span class="badge badge-ok">✓ Verbunden</span>';
      if (t.consentState === "granted") return '<span class="badge badge-danger">! Fehler beim letzten Abruf</span>';
      if (t.consentState === "pending") return '<span class="badge badge-warn">– Zustimmung noch nicht bestätigt</span>';
      return '<span class="badge badge-danger">! Fehler</span>';
    }

    function appCard(cfg) {
      const certInfo = cfg.certificate
        ? '<p class="small">✓ Zertifikat gespeichert · Fingerabdruck <span class="mono">' + esc(cfg.certificate.thumbprint) + "</span>" +
          (cfg.certificate.notAfter ? " · gültig bis " + esc(new Date(cfg.certificate.notAfter).toLocaleDateString("de-DE")) : "") + "</p>"
        : '<p class="small muted">– Noch kein Zertifikat gespeichert.</p>';
      return (
        '<section class="card stack" data-fold="m365-app" aria-labelledby="m365-app-h">' +
        '<div class="card-head"><h2 id="m365-app-h">App-Registrierung</h2>' +
        (cfg.configured ? '<span class="badge badge-ok">✓ Eingerichtet</span>' : '<span class="badge">– Nicht eingerichtet</span>') +
        "</div>" +
        '<p class="muted small">Eine mandantenfähige App in deinem eigenen Microsoft-Tenant (Entra ID → App-Registrierungen, „Konten in einem beliebigen Organisationsverzeichnis“). Die Kunden stimmen ihr einmal zu; Kundenpasswörter werden nie gebraucht. Anleitung: Handbuch → Einstellungen, Abschnitt Microsoft 365.</p>' +
        '<form id="m365-app-form" class="stack form-grid" novalidate>' +
        '<div class="field-row">' +
        '<div class="field"><label for="f-m365-client">Anwendungs-ID (Client-ID)</label><input id="f-m365-client" name="clientId" class="mono" spellcheck="false" autocomplete="off" value="' + esc(cfg.clientId) + '"><span class="hint">Die Anwendungs-ID aus Entra (36 Zeichen, mit Bindestrichen).</span></div>' +
        '<div class="field"><label for="f-m365-home">Verzeichnis-ID deines Tenants</label><input id="f-m365-home" name="homeTenantId" class="mono" spellcheck="false" autocomplete="off" value="' + esc(cfg.homeTenantId) + '"><span class="hint">Nur für „Anmeldung testen“.</span></div>' +
        "</div>" +
        '<div class="field"><label for="f-m365-mode">Anmeldung der App</label><select id="f-m365-mode" name="authMode">' +
        '<option value="secret"' + (cfg.authMode === "secret" ? " selected" : "") + ">Clientschlüssel</option>" +
        '<option value="certificate"' + (cfg.authMode === "certificate" ? " selected" : "") + ">Zertifikat (empfohlen)</option>" +
        "</select></div>" +
        '<div id="m365-secret-box"' + (cfg.authMode === "certificate" ? " hidden" : "") + ">" + secretField("clientSecret", "Clientschlüssel (Wert)", cfg.clientSecretSet, "clearClientSecret") + "</div>" +
        '<div id="m365-cert-box" class="stack"' + (cfg.authMode === "certificate" ? "" : " hidden") + ">" +
        certInfo +
        '<div class="field-row">' +
        '<div class="field"><label for="f-m365-cert">Zertifikat (.pem, .crt)</label><input id="f-m365-cert" type="file" accept=".pem,.crt,.cer,text/plain"><span class="hint">Öffentlicher Teil — dieselbe Datei lädst du in Entra unter „Zertifikate und Geheimnisse“ hoch.</span></div>' +
        '<div class="field"><label for="f-m365-key">Privater Schlüssel (.pem, .key)</label><input id="f-m365-key" type="file" accept=".pem,.key,text/plain"><span class="hint">Unverschlüsseltes PEM. Wird verschlüsselt gespeichert und nie wieder angezeigt.</span></div>' +
        "</div>" +
        (cfg.certificate ? '<label class="check"><input type="checkbox" name="clearCertificate"> Gespeichertes Zertifikat entfernen</label>' : "") +
        "</div>" +
        '<div class="field"><label for="f-m365-redirect">Umleitungs-URI (in Entra als „Web“ eintragen)</label>' +
        '<div class="input-with-actions"><input id="f-m365-redirect" class="mono" readonly value="' + esc(data.redirectUri) + '">' +
        '<button type="button" class="btn-icon" data-copy="f-m365-redirect" aria-label="Umleitungs-URI kopieren">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg></button></div></div>' +
        '<details class="fold"><summary>Benötigte Anwendungsberechtigungen (Microsoft Graph)</summary><div class="fold-body"><ul>' +
        data.permissions.map((p) => '<li><span class="mono">' + esc(p.name) + "</span> — " + esc(p.why) + "</li>").join("") +
        "</ul><p class=\"muted small\">Nur Anwendungsberechtigungen, nur lesend. Danach „Administratorzustimmung erteilen“ für den eigenen Tenant nicht nötig — die Zustimmung erteilt jeder Kunde für sich.</p></div></details>" +
        '<p class="form-error flash flash-error" hidden></p>' +
        '<div class="form-actions"><button type="button" class="btn btn-secondary" id="m365-verify">Anmeldung testen</button></div>' +
        "</form>" +
        '<label class="switch-line"><input type="checkbox" role="switch" id="m365-demo"' + (cfg.demo.active ? " checked" : "") + (cfg.demo.fromEnv ? " disabled" : "") + "> <span class=\"nowrap\">Demo-Modus</span> " +
        '<span class="hint">' + (cfg.demo.fromEnv ? "Durch die Umgebung eingeschaltet (M365_DEMO=1)." : "An: „Verbinden“ legt ohne Microsoft einen Demo-Tenant mit Beispieldaten an. Echte Tenants liefern immer echte Daten; einschalten geht nur, solange kein echter Tenant verbunden ist.") + "</span></label>" +
        "</section>"
      );
    }

    function tenantRows(list) {
      return list
        .map((t) => {
          const id = esc(t.customerCentralId);
          const name = t.customerName || "(unbekannter Kunde)";
          return (
            '<tr data-row-menu="" data-id="' + id + '">' +
            "<td><strong>" + esc(name) + "</strong>" +
            (t.customerNumber ? ' <span class="muted small mono">' + esc(t.customerNumber) + "</span>" : "") +
            (t.customerMissing ? '<div class="small">! Kunde nicht mehr im Kundenstamm</div>' : "") + "</td>" +
            "<td>" + (t.tenantId ? esc(t.tenantName || "—") + '<div class="muted small">' + esc(t.primaryDomain || "") + '</div><div class="muted small mono">' + esc(t.tenantId) + "</div>" : '<span class="muted">—</span>') + "</td>" +
            '<td><div class="cluster">' + statusBadge(t) + (t.demo ? '<span class="badge">Demo</span>' : "") + (t.enabled ? "" : '<span class="badge">– Abgleich aus</span>') + "</div>" +
            (t.lastError ? '<div class="small muted">' + esc(t.lastError) + "</div>" : "") + "</td>" +
            '<td class="nowrap">' + (t.lastCheckAt ? fmtDate(t.lastCheckAt) : "—") + "</td>" +
            '<td class="row-menu-cell">' + (window.stackRowMenu ? window.stackRowMenu.buttonHtml("Aktionen für " + name) : "") +
            '<span data-row-actions hidden>' +
            (t.tenantId ? '<button type="button" data-act="check" data-id="' + id + '">Verbindung prüfen</button>' : "") +
            '<button type="button" data-act="link" data-id="' + id + '">' + (t.tenantId ? "Neuen Zustimmungs-Link erzeugen" : "Zustimmungs-Link erzeugen") + "</button>" +
            '<button type="button" data-act="manual" data-id="' + id + '">Tenant-ID eintragen</button>' +
            (t.tenantId ? '<button type="button" data-act="toggle" data-id="' + id + '" data-on="' + (t.enabled ? "0" : "1") + '">' + (t.enabled ? "Abgleich ausschalten" : "Abgleich einschalten") + "</button>" : "") +
            '<button type="button" class="btn-danger" data-act="remove" data-id="' + id + '">Verbindung trennen</button>' +
            "</span></td></tr>"
          );
        })
        .join("");
    }

    function consentHtml() {
      if (!consentPanel) return "";
      return (
        '<div class="callout stack" id="m365-consent">' +
        "<p><strong>Zustimmungs-Link für " + esc(consentPanel.name) + "</strong></p>" +
        '<p class="small">Diesen Link an den globalen Administrator des Kunden geben — oder selbst öffnen und sich mit dessen Konto bei Microsoft anmelden. Nach der Zustimmung springt Microsoft hierher zurück. Landet der Rücksprung beim Kunden, genügt hier „Tenant-ID eintragen“. Gültig bis ' + esc(new Date(consentPanel.expiresAt).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })) + ", nur einmal verwendbar.</p>" +
        '<div class="input-with-actions"><input id="m365-consent-url" class="mono" readonly value="' + esc(consentPanel.url) + '">' +
        '<button type="button" class="btn-icon" data-copy="m365-consent-url" aria-label="Link kopieren"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg></button></div>' +
        '<div class="form-actions"><a class="btn btn-secondary" href="' + esc(consentPanel.url) + '" target="_blank" rel="noopener noreferrer">Link öffnen</a>' +
        '<button type="button" class="btn btn-ghost" id="m365-consent-close">Schließen</button></div>' +
        "</div>"
      );
    }

    function tenantsCard() {
      const connected = new Set(data.tenants.map((t) => t.customerCentralId));
      const free = data.customers.filter((c) => !connected.has(c.centralId));
      return (
        '<section class="card stack" data-fold="m365-tenants" aria-labelledby="m365-tenants-h">' +
        '<div class="card-head"><h2 id="m365-tenants-h">Kunden-Tenants</h2><span class="muted small">' + data.tenants.length + " verbunden</span></div>" +
        '<p class="muted small">Je Kunde ein Tenant. Die Dokumentation holt Benutzer, Lizenzen und MFA-Stand täglich und auf Knopfdruck (IT-Dokumentation → Benutzer). Übernommen wird dort nur, was ein Mensch bestätigt.</p>' +
        (data.syncSecretSet ? "" : '<div class="callout callout-warn">! Der Abgleich mit der Dokumentation ist noch nicht eingerichtet: Die Dokumentation kann die Daten erst abholen, wenn die Dienst-Schlüssel (SERVICE_KEY_*, SERVICE_PUBKEYS) eingerichtet sind.</div>') +
        (data.customersError ? '<div class="callout callout-danger">! Kundenstamm: ' + esc(data.customersError) + "</div>" : "") +
        '<form class="toolbar" id="m365-connect-form">' +
        '<label for="m365-customer" class="sr-only">Kunde</label><select id="m365-customer" required><option value="">Kunde wählen …</option>' +
        free.map((c) => '<option value="' + esc(c.centralId) + '">' + esc(c.name + (c.number ? " (" + c.number + ")" : "")) + "</option>").join("") +
        "</select>" +
        '<button type="submit" class="btn btn-primary">Microsoft 365 verbinden</button></form>' +
        consentHtml() +
        (data.tenants.length
          ? '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Kunde</th><th scope="col">Tenant</th><th scope="col">Status</th><th scope="col">Zuletzt geprüft</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead><tbody>' +
            tenantRows(data.tenants) + "</tbody></table></div>"
          : '<div class="empty-state"><p>Noch kein Kunde verbunden.</p></div>') +
        "</section>"
      );
    }

    function draw() {
      const cfg = data.config;
      container.innerHTML =
        '<div class="stack-lg">' +
        (cfg.demo.active ? '<div class="callout callout-warn">! Demo-Modus: „Verbinden“ legt Demo-Tenants mit erfundenen Beispieldaten an (Adressen unter *.example, ohne Verbindung zu Microsoft). Sie tragen in der Liste das Wort „Demo“.</div>' : "") +
        appCard(cfg) + tenantsCard() + "</div>";
      if (window.stackFold) window.stackFold.wire(container, { storageKey: "settings.folds" });
      wire();
    }

    async function load() {
      data = await api("/api/m365");
      draw();
    }

    async function readFile(input) {
      const f = input && input.files && input.files[0];
      if (!f) return "";
      if (f.size > 20000) throw new Error("Datei zu groß (höchstens 20 kB).");
      return f.text();
    }

    function wire() {
      const form = document.getElementById("m365-app-form");
      const mode = document.getElementById("f-m365-mode");
      mode.addEventListener("change", () => {
        document.getElementById("m365-secret-box").hidden = mode.value === "certificate";
        document.getElementById("m365-cert-box").hidden = mode.value !== "certificate";
      });
      // Speichern über die gemeinsame Leiste (shared/save-bar.js); „Anmeldung testen“ prüft den gespeicherten Stand.
      const save = async () => {
        const errEl = form.querySelector(".form-error");
        errEl.hidden = true;
        try {
          const body = {
            clientId: form.clientId.value.trim(),
            homeTenantId: form.homeTenantId.value.trim(),
            authMode: mode.value,
            clientSecret: form.clientSecret ? form.clientSecret.value : "",
            clearClientSecret: !!(form.clearClientSecret && form.clearClientSecret.checked),
            clearCertificate: !!(form.clearCertificate && form.clearCertificate.checked),
            certificatePem: await readFile(document.getElementById("f-m365-cert")),
            privateKeyPem: await readFile(document.getElementById("f-m365-key")),
          };
          data = await api("/api/m365/app", { method: "PUT", body });
          toast("Gespeichert.");
          draw();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
          if (err.fields) showFieldErrors(form, err.fields);
          throw err; // die Leiste bleibt offen
        }
      };
      window.stackSaveBar.attach(form, { onSave: save, onDiscard: () => draw() });
      document.getElementById("m365-verify").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const r = await api("/api/m365/app/verify", { method: "POST", body: {} });
          window.stackDialog.notice("✓ " + r.detail);
        } catch (err) {
          window.stackDialog.error(err.message);
        } finally {
          btn.disabled = false;
        }
      });
      const demo = document.getElementById("m365-demo");
      demo.addEventListener("change", async () => {
        try {
          data = await api("/api/m365/demo", { method: "PUT", body: { enabled: demo.checked } });
          toast(demo.checked ? "Demo-Modus eingeschaltet." : "Demo-Modus ausgeschaltet.");
          draw();
        } catch (err) {
          demo.checked = !demo.checked;
          window.stackDialog.error(err.message);
        }
      });
      document.getElementById("m365-connect-form").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const sel = document.getElementById("m365-customer");
        if (!sel.value) return;
        await connect(sel.value, sel.options[sel.selectedIndex].textContent);
      });
      const close = document.getElementById("m365-consent-close");
      if (close) close.addEventListener("click", () => { consentPanel = null; draw(); });
      container.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => rowAction(b.dataset.act, b.dataset.id, b.dataset.on)));
    }

    function tenantOf(id) {
      return data.tenants.find((t) => t.customerCentralId === id) || { customerName: "" };
    }

    async function connect(centralId, label) {
      try {
        const r = await api("/api/m365/customers/" + encodeURIComponent(centralId) + "/connect", { method: "POST", body: {} });
        if (r.demo) {
          toast("Demo-Tenant verbunden.");
          consentPanel = null;
        } else {
          consentPanel = { centralId, name: label, url: r.url, expiresAt: r.expiresAt };
        }
        await load();
      } catch (err) {
        window.stackDialog.error(err.message);
      }
    }

    async function rowAction(act, id, on) {
      const t = tenantOf(id);
      const name = t.customerName || "diesen Kunden";
      try {
        if (act === "check") {
          const r = await api("/api/m365/customers/" + encodeURIComponent(id) + "/check", { method: "POST", body: {} }).catch((err) => ({ failed: err }));
          if (r.failed) window.stackDialog.error(r.failed.message);
          else window.stackDialog.notice("✓ Verbindung zu „" + (r.check.tenantName || name) + "“ in Ordnung.");
        } else if (act === "link") {
          await connect(id, name);
          return;
        } else if (act === "manual") {
          const value = await window.stackDialog.prompt("Tenant-ID (Verzeichnis-ID) des Kunden. Sie steht im Entra Admin Center unter Übersicht und im Rücksprung-Link als „tenant=…“.", { title: "Tenant-ID für " + name, value: t.tenantId || "", confirmLabel: "Eintragen und prüfen" });
          if (value === null) return;
          const r = await api("/api/m365/customers/" + encodeURIComponent(id) + "/tenant", { method: "POST", body: { tenantId: value.trim() } }).catch((err) => ({ failed: err }));
          if (r.failed) window.stackDialog.error(r.failed.message);
          else window.stackDialog.notice("✓ Tenant verbunden.");
        } else if (act === "toggle") {
          await api("/api/m365/customers/" + encodeURIComponent(id), { method: "PUT", body: { enabled: on === "1" } });
          toast(on === "1" ? "Abgleich eingeschaltet." : "Abgleich ausgeschaltet.");
        } else if (act === "remove") {
          const ok = await window.stackDialog.confirm("Verbindung zu Microsoft 365 für „" + name + "“ trennen? Die Dokumentation holt danach nichts mehr ab; bereits übernommene Daten bleiben. Die Zustimmung im Tenant des Kunden entfernt dessen Administrator unter Entra ID → Unternehmensanwendungen.", { title: "Verbindung trennen", confirmLabel: "Trennen", danger: true });
          if (!ok) return;
          await api("/api/m365/customers/" + encodeURIComponent(id), { method: "DELETE" });
          toast("Verbindung getrennt.");
        }
      } catch (err) {
        window.stackDialog.error(err.message);
      }
      await load();
    }

    // Rücksprung von Microsoft auswerten, danach den Hash auf #/m365 zurücksetzen.
    function showReturn() {
      const parts = String(rest || "").split("/").filter(Boolean).map(decodeURIComponent);
      if (!parts.length) return;
      // history.state bleibt: app.js führt darin die Nummer des Verlaufseintrags (settingsPos).
      history.replaceState(history.state, "", "#/m365");
      const t = parts[1] ? tenantOf(parts[1]) : null;
      if (parts[0] === "verbunden") window.stackDialog.notice("✓ Microsoft 365 verbunden" + (t && t.customerName ? ": " + t.customerName : "") + ".");
      else if (parts[0] === "pruefen") window.stackDialog.warn("Zustimmung erhalten, aber die Prüfung ist noch nicht durchgegangen. In ein paar Minuten „Verbindung prüfen“.");
      else if (parts[0] === "fehler") window.stackDialog.error(ERRORS[parts[1]] || "Verbinden fehlgeschlagen.");
    }

    return load().then(showReturn);
  }

  window.settingsM365 = { render };
})();
