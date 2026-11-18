// Reiter „Chat-Kanäle“: Teams, Slack, Mattermost oder ein eigener JSON-Empfänger als dritter
// Benachrichtigungskanal neben E-Mail und Glocke. Server: routes/chat.js, Modell lib/chat.js.
// Geladen von app.js wie billing.js; stellt window.settingsChat.render(container, ctx) bereit.
// Die Webhook-Adresse ist ein Geheimnis: sie kommt nie zurück (der Server liefert nur den Host),
// das Feld ist maskiert mit Auge und Kopieren (app.js secretField). Die Bausteine (listHtml, formHtml,
// readForm …) sind reine Funktionen und laufen in den Tests ohne Browser.
(function () {
  "use strict";

  const PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>';
  const KIND_HINTS = {
    teams: "Teams: im Kanal unter „Workflows“ die Vorlage „Beim Empfang einer Webhook-Anfrage einen Beitrag im Kanal posten“ einrichten und die dort angezeigte HTTP-POST-Adresse hier eintragen.",
    slack: "Slack: unter api.slack.com/apps eine App mit „Incoming Webhooks“ anlegen, einem Kanal zuweisen und die Adresse (beginnt mit https://hooks.slack.com/services/) hier eintragen.",
    mattermost: "Mattermost: unter Integrationen → Eingehende Webhooks einen Webhook anlegen und seine Adresse (https://<Server>/hooks/…) hier eintragen.",
    generic: "Generisch: ein beliebiger https-Empfänger. Er bekommt einen POST mit JSON aus event, title, text, url, customer, severity und at.",
    discord: "Discord: unter Servereinstellungen → Integrationen → Webhooks einen Webhook anlegen und seine Adresse (https://discord.com/api/webhooks/…) hier eintragen.",
    ntfy: "ntfy: die Adresse des Themas, z. B. https://ntfy.sh/mein-geheimes-thema — die App ntfy auf dem Handy abonniert dasselbe Thema.",
    email: "E-Mail: eine oder mehrere Adressen, mit Komma getrennt (höchstens 10). Versand über den zentralen E-Mail-Konnektor.",
  };
  const kindHint = (kind) => KIND_HINTS[kind] || "";

  // --- Zustand als Wort mit Zeichen (nie nur Farbe) -------------------------------------------------------
  function stateBadge(ch) {
    if (ch.state === "abgeschaltet" || !ch.active) {
      return ch.lastError ? '<span class="badge badge-danger">✕ abgeschaltet</span>' : '<span class="badge">– abgeschaltet</span>';
    }
    if (ch.state === "fehlerhaft") return '<span class="badge badge-warn">! fehlerhaft</span>';
    return '<span class="badge badge-ok">✓ aktiv</span>';
  }

  function customersLabel(ch, esc) {
    if (!ch.customers.length) return "alle Kunden";
    const names = ch.customers.map((c) => c.name || c.id);
    return esc(names.slice(0, 2).join(", ")) + (names.length > 2 ? " +" + (names.length - 2) : "");
  }

  // --- Liste ----------------------------------------------------------------------------------------------
  function listHtml(channels, ctx) {
    const esc = ctx.esc;
    if (!channels.length) {
      return (
        '<div class="empty-state"><h3>Noch kein Kanal</h3>' +
        "<p>Ohne Kanal kommen Benachrichtigungen wie bisher per E-Mail und in der Glocke. Ein Kanal liefert sie zusätzlich nach Teams, Slack, Mattermost, Discord, ntfy oder an feste E-Mail-Adressen — und ist Ziel für Monitoring-Alarme und RMM-Benachrichtigungen.</p>" +
        '<button type="button" class="btn btn-primary" id="chat-new-empty">' + PLUS + " Kanal anlegen</button></div>"
      );
    }
    const rows = channels
      .map((ch) => {
        const last = ch.lastOkAt ? "Zuletzt zugestellt " + esc(ctx.fmtDate(ch.lastOkAt)) : "Noch nichts zugestellt";
        return (
          '<tr data-row-menu="">' +
          '<td data-label="Name"><button type="button" class="row-link" data-chat-edit="' + esc(ch.id) + '">' + esc(ch.name) + "</button>" +
          '<div class="small muted">' + esc(ch.url.hint) + (ch.source ? " · übernommen aus " + esc(ch.source === "status" ? "Monitoring" : ch.source === "doku" ? "RMM" : ch.source) : "") + "</div></td>" +
          '<td data-label="Art">' + esc(ch.kindLabel) + "</td>" +
          '<td data-label="Ereignisse">' + (ch.events.length ? ch.events.length + (ch.events.length === 1 ? " Ereignis" : " Ereignisse") : '<span class="muted">nur für Regeln</span>') + "</td>" +
          '<td data-label="Kunden">' + customersLabel(ch, esc) + "</td>" +
          '<td data-label="Zustand">' + stateBadge(ch) +
          (ch.lastError ? '<div class="small">' + esc(ch.lastError) + "</div>" : "") +
          '<div class="small muted">' + last + "</div></td>" +
          '<td class="row-menu-cell">' + (typeof ctx.rowMenuButton === "function" ? ctx.rowMenuButton("Aktionen für " + ch.name) : "") +
          '<div data-row-actions hidden>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-chat-test="' + esc(ch.id) + '">Testnachricht</button>' +
          (ch.active
            ? '<button type="button" class="btn btn-secondary btn-sm" data-chat-deactivate="' + esc(ch.id) + '">Abschalten</button>'
            : '<button type="button" class="btn btn-secondary btn-sm" data-chat-activate="' + esc(ch.id) + '">Erneut aktivieren</button>') +
          '<button type="button" class="btn btn-danger btn-sm" data-chat-delete="' + esc(ch.id) + '">Löschen</button>' +
          "</div></td></tr>"
        );
      })
      .join("");
    return (
      '<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Chat-Kanäle</caption>' +
      '<thead><tr><th scope="col">Name</th><th scope="col">Art</th><th scope="col">Ereignisse</th><th scope="col">Kunden</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>' +
      "<tbody>" + rows + "</tbody></table></div>"
    );
  }

  // Abgeschaltete Kanäle gehören nach oben, mit dem Grund und dem Weg zurück („Attention“ in dieser App).
  function alertsHtml(channels, ctx) {
    const esc = ctx.esc;
    return channels
      .filter((ch) => !ch.active && ch.lastError)
      .map(
        (ch) =>
          '<div class="callout callout-danger" role="alert"><strong>✕ Kanal „' + esc(ch.name) + "“ ist abgeschaltet.</strong> " +
          "Letzter Fehler: " + esc(ch.lastError) + ". Es wird nichts mehr gesendet, bis er wieder aktiviert ist. " +
          '<span class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-chat-test="' + esc(ch.id) + '">Testnachricht</button>' +
          '<button type="button" class="btn btn-primary btn-sm" data-chat-activate="' + esc(ch.id) + '">Erneut aktivieren</button></span></div>'
      )
      .join("");
  }

  // --- Kundenfilter -----------------------------------------------------------------------------------------
  function chipsHtml(selected, esc) {
    if (!selected.length) return '<ul class="taginput-chips" aria-label="Gewählte Kunden"></ul><span class="muted small">Alle Kunden</span>';
    return (
      '<ul class="taginput-chips" aria-label="Gewählte Kunden">' +
      selected
        .map(
          (c) =>
            '<li class="taginput-chip"><span class="taginput-chip-text">' + esc(c.name || c.id) + "</span>" +
            '<button type="button" class="taginput-remove" data-chat-cust-remove="' + esc(c.id) + '" aria-label="' + esc(c.name || c.id) + ' entfernen" title="Entfernen">×</button></li>'
        )
        .join("") +
      "</ul>"
    );
  }
  function optionsHtml(list, selected, esc) {
    const taken = new Set(selected.map((c) => c.id));
    return (
      '<option value="">Kunde suchen und hinzufügen …</option>' +
      list.filter((c) => !taken.has(c.id)).map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + (c.number ? " (" + esc(c.number) + ")" : "") + "</option>").join("")
    );
  }

  // --- Formular ---------------------------------------------------------------------------------------------
  function eventGroupsHtml(events, chosen, esc) {
    const groups = new Map();
    events.forEach((e) => {
      if (!groups.has(e.appLabel)) groups.set(e.appLabel, []);
      groups.get(e.appLabel).push(e);
    });
    return [...groups.entries()]
      .map(
        ([app, list]) =>
          '<fieldset class="chat-events-app"><legend>' + esc(app) + "</legend>" +
          '<div class="chat-switches">' +
          list.map((e) => '<label class="check"><input type="checkbox" name="events" value="' + esc(e.event) + '"' + (chosen.has(e.event) ? " checked" : "") + "> " + esc(e.label) + "</label>").join("") +
          "</div></fieldset>"
      )
      .join("");
  }

  // o: { channel|null, kinds, events, defaults, customers: { list, error }, selected, keyAvailable }
  function formHtml(o, ctx) {
    const esc = ctx.esc;
    const ch = o.channel;
    const kind = ch ? ch.kind : (o.kinds[0] || {}).kind || "teams";
    const chosen = new Set(ch ? ch.events : Object.keys(o.defaults).filter((k) => o.defaults[k]));
    let urlHint = "Wird verschlüsselt gespeichert und nie wieder angezeigt.";
    if (ch) {
      urlHint = ch.url.readable
        ? "✓ Gespeichert (verschlüsselt) für " + ch.url.hint + ". Wird nie wieder angezeigt — leer lassen = unverändert."
        : "! Die gespeicherte Adresse ist nicht lesbar (Schlüssel prüfen) — bitte neu eintragen.";
    }
    return (
      '<div class="card-head"><h2>' + (ch ? "Kanal „" + esc(ch.name) + "“" : "Neuer Kanal") + "</h2>" + (ch ? stateBadge(ch) : "") + "</div>" +
      (ch && ch.lastError ? '<div class="callout callout-warn">! Letzter Fehler: ' + esc(ch.lastError) + "</div>" : "") +
      (o.keyAvailable ? "" : '<div class="callout callout-danger">✕ SETTINGS_ENCRYPTION_KEY fehlt auf dem Server — die Adresse kann nicht gespeichert werden.</div>') +
      '<form id="chat-form" class="stack" novalidate>' +
      '<div class="field-row">' +
      '<div class="field"><label for="chat-name">Name</label><input id="chat-name" name="name" maxlength="80" required value="' + esc(ch ? ch.name : "") + '" placeholder="z. B. Alarme Bereitschaft"></div>' +
      '<div class="field"><label for="chat-kind">Art</label><select id="chat-kind" name="kind">' +
      o.kinds.map((k) => '<option value="' + esc(k.kind) + '"' + (k.kind === kind ? " selected" : "") + ">" + esc(k.label) + "</option>").join("") +
      "</select></div></div>" +
      ctx.secretField("url", "Adresse bzw. Empfänger", !!ch, null, { hint: urlHint }) +
      '<p class="hint" data-kind-hint>' + esc(kindHint(kind)) + "</p>" +
      '<fieldset class="field-group" data-error-for="events"><legend>Ereignisse (optional)</legend>' +
      '<p class="hint">Diese Ereignisse kommen in den Kanal. E-Mail und Glocke bleiben davon unberührt. Ohne Ereignis ist der Kanal nur Ziel für Regeln in Monitoring (Alarme) und RMM (Benachrichtigungen).</p>' +
      '<div class="cluster">' +
      '<button type="button" class="btn btn-ghost btn-sm" data-chat-events="all">Alle wählen</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-chat-events="none">Keine</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-chat-events="default">Vorgabe wählen</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-chat-save-defaults>Auswahl als Vorgabe für neue Kanäle merken</button></div>' +
      '<div class="chat-events">' + eventGroupsHtml(o.events, chosen, esc) + "</div></fieldset>" +
      '<fieldset class="field-group" data-error-for="customers"><legend>Kunden (optional)</legend>' +
      '<p class="hint">Ohne Auswahl kommen Ereignisse zu allen Kunden. Mit Auswahl nur Ereignisse, die zu einem dieser Kunden gehören — Ereignisse ohne Kundenbezug werden dann nicht gesendet.</p>' +
      (o.customers.error ? '<div class="callout callout-warn">! Kundenliste nicht verfügbar: ' + esc(o.customers.error) + "</div>" : "") +
      '<div class="taginput" id="chat-cust-box">' + chipsHtml(o.selected, esc) + "</div>" +
      '<label for="chat-cust-add" class="sr-only">Kunde hinzufügen</label>' +
      '<select id="chat-cust-add" data-search>' + optionsHtml(o.customers.list, o.selected, esc) + "</select></fieldset>" +
      '<p class="field-error form-error" hidden></p>' +
      '<div class="form-actions">' +
      '<button type="button" class="btn btn-ghost" id="chat-cancel">Abbrechen</button>' +
      (ch ? '<button type="button" class="btn btn-secondary" data-chat-form-test title="Sendet eine Testnachricht an die gespeicherte Adresse">Testnachricht senden</button>' : "") +
      (ch && !ch.active ? '<button type="button" class="btn btn-secondary" data-chat-form-activate>Erneut aktivieren</button>' : "") +
      '<button type="submit" class="btn btn-primary"' + (o.keyAvailable ? "" : ' disabled aria-disabled="true"') + ">" + (ch ? "Speichern" : "Kanal anlegen") + "</button>" +
      "</div></form>"
    );
  }

  // Was das Formular an den Server schickt. Leere Adresse beim Ändern = unverändert (nicht mitgeschickt).
  function readForm(form, customers) {
    const body = {
      name: String(form.querySelector('[name="name"]').value || "").trim(),
      kind: form.querySelector('[name="kind"]').value,
      events: Array.from(form.querySelectorAll('input[name="events"]:checked')).map((el) => el.value),
      customers: customers.map((c) => ({ id: c.id, name: c.name })),
    };
    const url = String(form.querySelector('[name="url"]').value || "").trim();
    if (url) body.url = url;
    return body;
  }

  // --- Ansicht ----------------------------------------------------------------------------------------------
  function render(container, ctx) {
    const { api, escapeHtml: esc, toast, fmtDate, secretField, showFieldErrors, formError, actionsEl } = ctx;
    const builders = { esc, fmtDate, secretField, rowMenuButton: (label) => (window.stackRowMenu ? window.stackRowMenu.buttonHtml(label) : "") };
    const state = { channels: [], kinds: [], events: [], defaults: {}, keyAvailable: true, customers: null, editing: null, selected: [] };

    container.innerHTML =
      '<div class="stack">' +
      '<p class="muted">Die Kanäle des ganzen Stacks: Teams, Slack, Mattermost, Discord, ntfy, feste E-Mail-Adressen oder ein eigener Empfänger. Je Kanal wählst du die Ereignisse und optional die Kunden; Monitoring-Alarme und RMM-Benachrichtigungen wählen ihre Ziele ebenfalls hier. Die Adresse wird verschlüsselt gespeichert und nie wieder angezeigt. Nach drei Fehlschlägen in Folge wird ein Kanal abgeschaltet und die Administration benachrichtigt.</p>' +
      '<div id="chat-alerts" class="stack"></div>' +
      '<section class="card" aria-labelledby="chat-h"><div class="card-head"><h2 id="chat-h">Kanäle</h2></div><div id="chat-list"></div></section>' +
      '<section class="card" id="chat-editor" hidden aria-live="polite"></section>' +
      "</div>";
    const listEl = container.querySelector("#chat-list");
    const alertsEl = container.querySelector("#chat-alerts");
    const editorEl = container.querySelector("#chat-editor");
    if (actionsEl) {
      actionsEl.innerHTML = '<button type="button" class="btn btn-primary" id="chat-new">' + PLUS + " Kanal anlegen</button>";
      actionsEl.querySelector("#chat-new").addEventListener("click", () => openEditor(null));
    }

    const byId = (id) => state.channels.find((c) => c.id === id);

    async function load() {
      const data = await api("/api/chat");
      Object.assign(state, { channels: data.channels, kinds: data.kinds, events: data.events, defaults: data.defaults, keyAvailable: data.keyAvailable });
      renderList();
    }

    function renderList() {
      listEl.innerHTML = listHtml(state.channels, builders);
      alertsEl.innerHTML = alertsHtml(state.channels, builders);
      const empty = listEl.querySelector("#chat-new-empty");
      if (empty) empty.addEventListener("click", () => openEditor(null));
    }

    async function run(path, method, message) {
      try {
        const r = await api(path, { method, body: method === "DELETE" ? undefined : {} });
        if (message) toast(message);
        await load();
        return r;
      } catch (err) {
        window.stackDialog.error(err.message);
        return null;
      }
    }

    async function sendTest(id) {
      try {
        const r = await api("/api/chat/channels/" + encodeURIComponent(id) + "/test", { method: "POST", body: {} });
        if (r.ok) toast("Testnachricht gesendet.");
        else window.stackDialog.warn("Testnachricht fehlgeschlagen: " + (r.error || "unbekannter Fehler"));
        await load();
      } catch (err) {
        window.stackDialog.error(err.message);
      }
    }

    async function removeChannel(id) {
      const ch = byId(id);
      if (!ch) return;
      const ok = await window.stackDialog.confirm("Chat-Kanal „" + ch.name + "“ löschen? Es werden keine Benachrichtigungen mehr dorthin gesendet.", { title: "Kanal löschen", confirmLabel: "Löschen" });
      if (!ok) return;
      if (await run("/api/chat/channels/" + encodeURIComponent(id), "DELETE", "Kanal gelöscht.")) {
        if (state.editing && state.editing.id === id) closeEditor();
      }
    }

    // Klicks in Liste und Hinweisen (Delegation: die Teile werden neu gezeichnet). Am eigenen Rahmen, nicht
    // am wiederverwendeten Container — sonst stapeln sich die Zuhörer bei jedem Öffnen des Reiters.
    const root = container.firstElementChild;
    root.addEventListener("click", (ev) => {
      const t = ev.target.closest("[data-chat-edit],[data-chat-test],[data-chat-activate],[data-chat-deactivate],[data-chat-delete]");
      if (!t || !root.contains(t)) return;
      if (t.dataset.chatEdit) openEditor(byId(t.dataset.chatEdit));
      else if (t.dataset.chatTest) sendTest(t.dataset.chatTest);
      else if (t.dataset.chatActivate) run("/api/chat/channels/" + encodeURIComponent(t.dataset.chatActivate) + "/activate", "POST", "Kanal wieder aktiviert.");
      else if (t.dataset.chatDeactivate) run("/api/chat/channels/" + encodeURIComponent(t.dataset.chatDeactivate) + "/deactivate", "POST", "Kanal abgeschaltet.");
      else if (t.dataset.chatDelete) removeChannel(t.dataset.chatDelete);
    });

    function closeEditor() {
      state.editing = null;
      editorEl.hidden = true;
      editorEl.innerHTML = "";
    }

    async function ensureCustomers() {
      if (state.customers) return state.customers;
      try {
        state.customers = await api("/api/chat/customers");
      } catch (err) {
        state.customers = { customers: [], error: err.message };
      }
      return state.customers;
    }

    async function openEditor(ch) {
      const c = await ensureCustomers();
      state.editing = ch || null;
      state.selected = ch ? ch.customers.map((x) => ({ id: x.id, name: x.name })) : [];
      editorEl.hidden = false;
      editorEl.innerHTML = formHtml({ channel: ch || null, kinds: state.kinds, events: state.events, defaults: state.defaults, customers: { list: c.customers, error: c.error }, selected: state.selected, keyAvailable: state.keyAvailable }, builders);
      wireForm(editorEl.querySelector("#chat-form"), c.customers);
      editorEl.querySelector("#chat-name").focus();
    }

    function wireForm(form, customerList) {
      const redrawCustomers = () => {
        form.querySelector("#chat-cust-box").innerHTML = chipsHtml(state.selected, esc);
        form.querySelector("#chat-cust-add").innerHTML = optionsHtml(customerList, state.selected, esc);
      };
      form.querySelector("#chat-kind").addEventListener("change", (ev) => {
        form.querySelector("[data-kind-hint]").textContent = kindHint(ev.target.value);
      });
      form.querySelector("#chat-cancel").addEventListener("click", closeEditor);
      form.querySelectorAll("[data-chat-events]").forEach((b) =>
        b.addEventListener("click", () => {
          form.querySelectorAll('input[name="events"]').forEach((cb) => {
            cb.checked = b.dataset.chatEvents === "all" ? true : b.dataset.chatEvents === "none" ? false : !!state.defaults[cb.value];
          });
        })
      );
      form.querySelector("[data-chat-save-defaults]").addEventListener("click", async () => {
        const chosen = new Set(Array.from(form.querySelectorAll('input[name="events"]:checked')).map((cb) => cb.value));
        const body = {};
        state.events.forEach((e) => { body[e.event] = chosen.has(e.event); });
        try {
          const r = await api("/api/chat/defaults", { method: "PUT", body });
          state.defaults = r.defaults;
          toast("Vorgabe für neue Kanäle gespeichert.");
        } catch (err) {
          window.stackDialog.error(err.message);
        }
      });
      form.querySelector("#chat-cust-add").addEventListener("change", (ev) => {
        const found = customerList.find((c) => c.id === ev.target.value);
        if (found && !state.selected.some((c) => c.id === found.id)) state.selected.push({ id: found.id, name: found.name });
        redrawCustomers();
        form.querySelector("#chat-cust-add").focus();
      });
      form.querySelector("#chat-cust-box").addEventListener("click", (ev) => {
        const x = ev.target.closest("[data-chat-cust-remove]");
        if (!x) return;
        state.selected = state.selected.filter((c) => c.id !== x.dataset.chatCustRemove);
        redrawCustomers();
        form.querySelector("#chat-cust-add").focus();
      });
      const testBtn = form.querySelector("[data-chat-form-test]");
      if (testBtn) testBtn.addEventListener("click", () => sendTest(state.editing.id));
      const activateBtn = form.querySelector("[data-chat-form-activate]");
      if (activateBtn) {
        activateBtn.addEventListener("click", async () => {
          const id = state.editing.id;
          if (await run("/api/chat/channels/" + encodeURIComponent(id) + "/activate", "POST", "Kanal wieder aktiviert.")) openEditor(byId(id));
        });
      }
      form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        save(form);
      });
    }

    async function save(form) {
      formError(form, "");
      const body = readForm(form, state.selected);
      const editing = state.editing;
      try {
        await (editing ? api("/api/chat/channels/" + encodeURIComponent(editing.id), { method: "PUT", body }) : api("/api/chat/channels", { method: "POST", body }));
        toast("Kanal gespeichert.");
        closeEditor();
        await load();
      } catch (err) {
        if (err.fields) showFieldErrors(form, err.fields);
        formError(form, err.message);
      }
    }

    load().catch((err) => {
      listEl.innerHTML = '<div class="callout callout-danger">! ' + esc(err.message) + "</div>";
    });
  }

  window.settingsChat = { render, listHtml, alertsHtml, formHtml, readForm, stateBadge, kindHint, chipsHtml, optionsHtml };
})();
