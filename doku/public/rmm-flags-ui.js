// rmm-flags-ui.js — RMM › RMM-Einstellungen › Erweitert › Funktionsschalter und Notaus (#/rmm/flags).
//
// Bis Audit B (2026-11-13) stand diese Seite als sieben hohe Karten in app.js: je Karte ein technischer Schlüssel,
// ein globaler Schalter als Häkchen und ein dauerhaft offenes Ausnahme-Formular mit drei Auswahlfeldern. Jetzt zwei
// kompakte Tabellen (Notaus und Notbremse · Funktionsschalter) mit den Spalten Schalter · Bedeutung · Zustand ·
// Ausnahmen; Ausnahmen lesen, anlegen und entfernen geschieht im Dialog. Interne Schlüssel und Umgebungsnamen stehen
// nicht im sichtbaren Text. Die Regeln selbst (feature-flags.js, PUT /api/rmm/flags) bleiben unverändert.
//
// Geladen nach app.js (api, can, view, escapeHtml, openDialog, closeDialog, loadingHtml, setHeaderPath).
"use strict";

// Ein Satz je Schalter für die Tabelle. Neue Schalter ohne Eintrag bekommen den ersten Satz ihrer Beschreibung,
// ohne Klammern (dort stehen Kapitel- und Umgebungsnamen).
const FLAG_SUMMARIES = {
  reboot_command: "Geräte dürfen über die Agentenliste neu gestartet werden.",
  service_restart_command: "Dienste auf Geräten starten, anhalten, neu starten und ihren Starttyp ändern.",
  auto_remediation: "Checks mit hinterlegter Behebung lösen beim Alarm selbst einen Befehl aus.",
  help_request_ticket: "„Hilfe anfordern“ im Taskleistensymbol legt zusätzlich ein Ticket im Service Desk an.",
  agent_commands: "Agenten holen Befehle ab. Aus ist der Notaus: die Warteschlange bleibt stehen.",
  automation_commands: "Skripte und Automatik werden ausgeliefert. Aus hält nur diese an, Werkzeuge am Gerät laufen weiter.",
  patch_rollout: "Windows- und Software-Updates dürfen installiert werden. Aus ist die Patch-Notbremse.",
};

function flagSummary(key, def) {
  if (FLAG_SUMMARIES[key]) return FLAG_SUMMARIES[key];
  const text = String((def && def.description) || "").replace(/\s*\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
  const first = /^(.+?[.!?])(\s|$)/.exec(text);
  return first ? first[1] : text;
}

// Die Zeilen der beiden Tabellen: Notaus-Stufen (killSwitch) und übrige Schalter, je in der Reihenfolge des Servers.
function flagGroups(flags) {
  const entries = Object.entries(flags || {});
  return {
    stops: entries.filter(([, d]) => d.killSwitch),
    features: entries.filter(([, d]) => !d.killSwitch),
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { FLAG_SUMMARIES, flagSummary, flagGroups };

const FLAG_SCOPE_LABEL = { customer: "Kunde", location: "Standort", device: "Gerät" };

async function renderFeatureFlags() {
  view.innerHTML = loadingHtml("Lädt Funktionsschalter …");
  const [{ flags, items }, { customers }] = await Promise.all([api("/api/rmm/flags"), api("/api/customers")]);
  setHeaderPath(["RMM", "#/rmm"], ["RMM-Einstellungen", "#/rmm/konfiguration"], "Funktionsschalter und Notaus");
  const editable = can("rmm.flags.edit");
  const { stops, features } = flagGroups(flags);

  const rowsOf = (key) => items.filter((i) => i.flag === key);
  const stateOf = (key, def) => {
    const global = rowsOf(key).find((r) => r.scope === "global");
    // defaultEnabled: true gilt für den Notaus (agent_commands): ohne globale Zeile ist der Schalter AN.
    const defaultOn = def.defaultEnabled === true;
    return { defaultOn, on: global ? !!global.enabled : defaultOn };
  };

  const stateCell = (key, def) => {
    if (def.planned) return `<span class="muted">geplant, noch kein Schalter</span>`;
    const { defaultOn, on } = stateOf(key, def);
    if (key === "patch_rollout") {
      // Die Patch-Notbremse schaltet man global in Windows Update, je Kunde beim Kunden — hier nur der Zustand mit Link.
      return `${on ? `<span class="st-text st-ok"><span aria-hidden="true">✓</span> an</span>` : `<span class="st-text st-crit"><span aria-hidden="true">✕</span> Notbremse gezogen</span>`}
        <a class="text-sm" href="#/rmm/updates">In Windows Update ändern</a>`;
    }
    const mayChange = editable && !(def.killSwitch && !on && !can("rmm.notaus.loesen"));
    return `<label class="switch-line"><input type="checkbox" role="switch" class="flag-global-toggle" data-flag="${key}" data-default-on="${defaultOn ? "1" : "0"}" ${on ? "checked" : ""} ${mayChange ? "" : "disabled"}>
      <span>${on ? "an" : "aus"}</span></label>
      <span class="text-xs muted">Standard: ${defaultOn ? "an" : "aus"}</span>`;
  };

  const overridesCell = (key, def) => {
    if (def.planned) return "";
    const n = rowsOf(key).filter((r) => r.scope !== "global" && (def.killSwitch ? !r.enabled : true)).length;
    const label = n ? `${n} ${n === 1 ? "Ausnahme" : "Ausnahmen"}` : "keine";
    return `<button type="button" class="btn btn-ghost btn-sm" data-overrides="${key}" aria-label="Ausnahmen für ${escapeHtml(def.label)}: ${label}">${label}${editable && !def.killSwitch ? " · bearbeiten" : n ? " · ansehen" : ""}</button>`;
  };

  const table = (title, intro, entries) => entries.length ? `<section class="card">
      <h2 class="mt-0">${escapeHtml(title)}</h2>
      <p class="mt-0 muted measure">${escapeHtml(intro)}</p>
      <div class="table-wrap"><table class="data-table">
        <caption class="sr-only">${escapeHtml(title)}</caption>
        <thead><tr><th scope="col">Schalter</th><th scope="col">Bedeutung</th><th scope="col">Zustand</th><th scope="col">Ausnahmen</th></tr></thead>
        <tbody>${entries.map(([key, def]) => `<tr data-flag="${key}">
          <th scope="row" data-card="title">${escapeHtml(def.label)}</th>
          <td data-card="meta">${escapeHtml(flagSummary(key, def))}</td>
          <td>${stateCell(key, def)}</td>
          <td>${overridesCell(key, def)}</td>
        </tr>`).join("")}</tbody>
      </table></div>
    </section>` : "";

  // Ein ausgelöster Notaus steht über den Tabellen, damit er nicht übersehen wird.
  const stopped = stops.filter(([key, def]) => !def.planned && def.defaultEnabled === true && !stateOf(key, def).on && key !== "patch_rollout");
  const stoppedHtml = stopped.map(([key]) => `<div class="callout callout-danger" role="status"><p><span aria-hidden="true">✕</span>
      ${key === "automation_commands"
        ? `<strong>Skripte und Automatik angehalten.</strong> Werkzeuge am Gerät gehen weiter; Skripte bleiben in der Warteschlange, Jobs, Checks und Patchverwaltung legen keine neuen Befehle an.`
        : `<strong>Befehlsauslieferung angehalten.</strong> Die Agenten melden weiter, holen aber keine Befehle mehr ab — außer „Prozesse anzeigen“ und „Prozess beenden“, damit sich ein laufendes Skript stoppen lässt.`}
      ${can("rmm.notaus.loesen") ? "" : "Aufheben darf nur, wer das Recht „Notaus lösen“ hat (Standard: Admins)."}</p></div>`).join("");

  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Funktionsschalter und Notaus</h1>
        <p class="measure muted">Riskante Funktionen sind aus, bis jemand sie freischaltet — für alle oder nur für einen Kunden, Standort oder ein Gerät. Die spezifischste Ebene gewinnt.</p></div>
    </div>
    <div class="stack">
      ${stoppedHtml}
      ${table("Notaus und Notbremse", "Halten Befehle oder Updates sofort an. Ausgelöst wird für alle hier, je Kunde bei dessen RMM-Einstellungen unter Notaus.", stops)}
      ${table("Funktionsschalter", "Einzelne Funktionen freischalten. Eine Ausnahme gilt nur für einen Kunden, Standort oder ein Gerät.", features)}
    </div>`;

  view.querySelectorAll(".flag-global-toggle").forEach((cb) =>
    cb.addEventListener("change", async () => {
      // Ein Flag global AUSzuschalten, das standardmäßig an ist, ist der Notaus: er hält die
      // Befehlsauslieferung für JEDES Gerät an. Vorher die Zahl der betroffenen Geräte zeigen
      // (Sicherheitsbericht 4, Punkt 4 — „kein Modul zeigt, wie viele Objekte betroffen sind").
      if (cb.dataset.defaultOn === "1" && !cb.checked) {
        const overview = await api("/api/rmm/overview").catch(() => null);
        const n = overview?.agents?.total ?? null;
        const scriptsOnly = cb.dataset.flag === "automation_commands";
        const frage =
          (scriptsOnly ? `Skripte und Automatik für ALLE Agenten anhalten?\n\n` : `Befehlsauslieferung für ALLE Agenten anhalten?\n\n`) +
          (n === null ? "" : `${n} ${n === 1 ? "Gerät ist" : "Geräte sind"} betroffen.\n\n`) +
          (scriptsOnly
            ? `Werkzeuge am Gerät bleiben nutzbar. Skripte bleiben in der Warteschlange; Jobs, Checks, Automatik und Patchverwaltung legen keine neuen Befehle an.`
            : `Die Agenten melden weiter; wartende Befehle bleiben in der Warteschlange stehen, bis der Schalter wieder an ist. „Prozesse anzeigen“ und „Prozess beenden“ gehen weiter durch.`);
        if (!await stackDialog.confirm(frage, { title: "Notaus", confirmLabel: "Anhalten", danger: true })) {
          cb.checked = true;
          return;
        }
      }
      try {
        await api("/api/rmm/flags", { method: "PUT", body: JSON.stringify({ flag: cb.dataset.flag, scope: "global", enabled: cb.checked }) });
        await renderFeatureFlags();
      } catch (err) { cb.checked = !cb.checked; stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
    })
  );

  // Ausnahmen im Dialog: lesen, anlegen, entfernen. Nach jeder Änderung lädt die Seite neu und der Dialog öffnet wieder.
  const openOverrides = (key) => {
    const def = flags[key];
    const rows = rowsOf(key).filter((r) => r.scope !== "global");
    const mayEdit = editable && !def.killSwitch;
    const list = def.killSwitch ? killSwitchOverridesHtml(rows)
      : rows.length ? `<ul class="rel-list">${rows.map((o) => `<li class="gap-3 rel-item">
          <span>${FLAG_SCOPE_LABEL[o.scope] || o.scope} <strong>${escapeHtml(o.scope_name || String(o.scope_id))}</strong>: ${o.enabled ? "an" : "aus"}</span>
          <span class="text-xs muted">${escapeHtml(rmmAuthorName(o.updated_by))}</span>
          ${mayEdit ? `<button type="button" class="ml-auto btn btn-ghost btn-sm" data-flag-del="${o.id}">Entfernen</button>` : ""}
        </li>`).join("")}</ul>`
        : `<p class="text-sm muted">Keine Ausnahmen — der Schalter gilt überall gleich.</p>`;
    const form = mayEdit ? `<form class="form-grid" id="flag-add-form">
        <div class="field"><label for="fa-scope">Gilt für</label><select id="fa-scope" name="scope">
          <option value="customer">einen Kunden</option><option value="location">einen Standort (Nummer)</option><option value="device">ein Gerät (Nummer)</option></select></div>
        <div class="field" id="fa-customer-field"><label for="fa-customer">Kunde</label><select id="fa-customer" name="customer_id" required>
          <option value="">Kunde wählen …</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
        <div class="field hidden" id="fa-id-field"><label for="fa-id">Nummer</label><input id="fa-id" name="scope_id" type="number" min="1" placeholder="z. B. 12"></div>
        <div class="field"><label for="fa-enabled">Schalter dort</label><select id="fa-enabled" name="enabled"><option value="true">an</option><option value="false">aus</option></select></div>
        <div class="cluster"><button type="submit" class="btn btn-primary">Ausnahme anlegen</button><button type="button" class="btn btn-ghost" data-cancel>Schließen</button></div>
      </form>` : `<div class="cluster"><button type="button" class="btn btn-ghost" data-cancel>Schließen</button></div>`;
    openDialog(`<h2>Ausnahmen: ${escapeHtml(def.label)}</h2>
      <p class="text-sm muted measure">${escapeHtml(flagSummary(key, def))}</p>
      ${list}${form}`, { wide: mayEdit });
    dialogContent.querySelector("[data-cancel]")?.addEventListener("click", closeDialog);
    dialogContent.querySelectorAll("[data-flag-del]").forEach((btn) => btn.addEventListener("click", async () => {
      try { await api(`/api/rmm/flags/${btn.dataset.flagDel}`, { method: "DELETE" }); closeDialog(); await renderFeatureFlags(); openOverridesAfter(key); }
      catch (err) { stackDialog.error(err.message || "Entfernen fehlgeschlagen."); }
    }));
    const scopeSel = dialogContent.querySelector("#fa-scope");
    if (scopeSel) scopeSel.addEventListener("change", () => {
      const isCustomer = scopeSel.value === "customer";
      dialogContent.querySelector("#fa-customer-field").classList.toggle("hidden", !isCustomer);
      dialogContent.querySelector("#fa-customer").required = isCustomer;
      dialogContent.querySelector("#fa-id-field").classList.toggle("hidden", isCustomer);
      dialogContent.querySelector("#fa-id").required = !isCustomer;
    });
    dialogContent.querySelector("#flag-add-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const scope = scopeSel.value;
      const scope_id = Number(scope === "customer" ? dialogContent.querySelector("#fa-customer").value : dialogContent.querySelector("#fa-id").value);
      try {
        await api("/api/rmm/flags", { method: "PUT", body: JSON.stringify({ flag: key, scope, scope_id, enabled: dialogContent.querySelector("#fa-enabled").value === "true" }) });
        closeDialog();
        await renderFeatureFlags();
        openOverridesAfter(key);
      } catch (err) { stackDialog.error(err.message || "Konnte nicht gespeichert werden."); }
    });
  };
  // renderFeatureFlags hat die Seite neu gezeichnet: der neue Aufruf hat frische Daten, also dessen Dialog öffnen.
  const openOverridesAfter = (key) => view.querySelector(`[data-overrides="${key}"]`)?.click();
  view.querySelectorAll("[data-overrides]").forEach((btn) => btn.addEventListener("click", () => openOverrides(btn.dataset.overrides)));
}
