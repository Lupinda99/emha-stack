// settings — Oberfläche der Einstellungen. Vanilla JS, kein Build-Schritt, keine Inline-Skripte
// (CSP script-src 'self'). Seit 2026-11-13 eine Seitennavigation mit Gruppen (Firma · Kommunikation ·
// Zugänge · Integrationen · Apps · System) statt elf flacher Reiter; Gruppen, Titel, Einleitungen und
// alte Adressen stammen aus shared/settings-index.js. Jede Ansicht hat eine eigene H1 mit einem
// Einleitungssatz. Formulare speichern über die schwebende Leiste (shared/save-bar.js).
// Administratoren sehen alle Bereiche (der Server prüft jede Admin-Route selbst), alle anderen nur
// „Meine Rechte“ — Persönliches und Benachrichtigungen liegen im Profil.
//
// Benutzer baut routes/users.js + public/users.js (eigener Teil, Vertrag Abschnitt 8): diese Datei
// lädt /users.js nach und ruft window.settingsUsers.render(container, ctx). Fehlt die Datei, zeigt der
// Bereich einen leeren Zustand.
(function () {
  "use strict";
  // Anzeigename statt Slug in Hilfetexten (window.stack.appName aus shared/links.js, wie lookup);
  // fehlt links.js, der feste Anzeigename.
  const STATUS_NAME = (window.stack && typeof window.stack.appName === "function" && window.stack.appName("status")) || "Monitoring";

  const view = document.getElementById("view");
  view.innerHTML = loadingBox();
  const titleEl = document.getElementById("view-title");
  const actionsEl = document.getElementById("view-actions");
  const introEl = document.getElementById("view-intro");
  let me = { username: "", name: "", email: "", isAdmin: false, mailConfigured: false, usersModule: false, domain: "", brandName: "" };

  // --- Hilfen -----------------------------------------------------------------------------------
  function escapeHtml(str) {
    const d = document.createElement("div");
    d.textContent = str == null ? "" : String(str);
    return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmtDate(ts) {
    // Bug 2026-09-28: dateStyle:"short" lieferte ein zweistelliges Jahr.
    return window.stackFormat.dateTime(ts);
  }
  // Nur fürs Protokoll (Audit-Log): Sekunden gehören laut Glossar in Protokolle/Monitoring-Logs.
  function fmtDateSeconds(ts) {
    return window.stackFormat.dateTimeSeconds(ts);
  }
  // TX-03: Netz-, Sitzungs- und Neustartfehler sagen, was zu tun ist (friendlyFetchError, shared/dialog.js).
  async function api(path, opts) {
    const o = opts || {};
    let res;
    try {
      res = await fetch(path, {
        method: o.method || "GET",
        headers: o.body !== undefined ? { "content-type": "application/json" } : undefined,
        body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      });
    } catch (err) {
      throw new Error(friendlyFetchError(err));
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = friendlyFetchError.httpError(res, data);
      err.fields = data.fields || null;
      throw err;
    }
    return data;
  }
  // Ladehinweis mit Drehpunkt; das Wort kommt aus der gemeinsamen Konstante (TX-14).
  function loadingBox() {
    return '<div class="loading-state" role="status"><span class="spinner" aria-hidden="true"></span> ' + stackText.LOADING + "</div>";
  }
  // Design-Runde 4 (Paket d4-rest): eigener Toast-Nachbau entfernt — shared/dialog.js liefert
  // denselben Toast (dieselbe Region, dieselben Klassen) mit Zeichen bei Warnung/Fehler, ohne dass
  // die rund 25 Aufrufstellen unten sich ändern mussten.
  function toast(message, variant) {
    if (variant === "warn") return window.stackDialog.warn(message);
    if (variant === "danger") return window.stackDialog.error(message);
    return window.stackDialog.notice("✓ " + message);
  }

  // Status nie nur per Farbe: Zeichen + Wort.
  function stateBadge(ok, yes, no) {
    return ok ? '<span class="st-text st-ok is-quiet">✓ ' + escapeHtml(yes) + "</span>" : '<span class="badge">– ' + escapeHtml(no) + "</span>";
  }

  // AX-05: Serverfehler am Formular melden — angesagt, mit dem Feld verbunden, Fokus (stackDialog.fieldError).
  // Hat der Server Feldfehler geschickt (fields: { "smtp.host": "…" }), stehen sie an den Feldern; sonst die
  // Meldung in der Formularzeile. Nicht Zuordenbares landet ebenfalls in der Zeile.
  function reportError(form, err, fields) {
    const f = fields || (err && err.fields);
    if (f && Object.keys(f).length) stackDialog.fieldError(form, f);
    else stackDialog.fieldError(form, (err && err.message) || "");
  }

  // Passwort-/Geheimnisfeld (Bauregel 4): maskiert, Auge zum Aufdecken, Kopieren. Gespeicherte
  // Werte kommen nie zurück — das Feld zeigt nur „gespeichert", leer lassen = unverändert.
  function secretField(name, label, isSet, clearName, opts) {
    const o = opts || {};
    const id = "f-" + name.replace(/\W/g, "-");
    return (
      '<div class="field">' +
      '<label for="' + id + '">' + escapeHtml(label) + "</label>" +
      '<div class="input-with-actions">' +
      '<input id="' + id + '" name="' + escapeHtml(name) + '" type="password" autocomplete="new-password" spellcheck="false" placeholder="' +
      (isSet ? "gespeichert, leer = behalten" : "noch nicht gesetzt") + '">' +
      '<button type="button" class="btn-icon" data-reveal="' + id + '" aria-label="' + escapeHtml(label) + ' anzeigen" aria-pressed="false">' + stackIcon("eye") + "</button>" +
      '<button type="button" class="btn-icon" data-copy="' + id + '" aria-label="' + escapeHtml(label) + ' kopieren"' +
      (isSet ? ' data-stored="1" disabled aria-disabled="true" title="Gespeichert – nur neu setzen möglich (der Wert wird nie wieder angezeigt)"' : "") + ">" + stackIcon("copy") + "</button>" +
      "</div>" +
      '<span class="hint">' + (o.hint != null ? escapeHtml(o.hint) : isSet ? "✓ Gespeichert (verschlüsselt). Wird nie wieder angezeigt und beim Ändern von Server, Port, Benutzer oder Verschlüsselung verworfen." : "– Noch nicht gespeichert.") + "</span>" +
      (isSet && clearName ? '<label class="check"><input type="checkbox" name="' + escapeHtml(clearName) + '"> Gespeicherten Wert entfernen</label>' : "") +
      "</div>"
    );
  }
  // Gespeicherter Wert: „Kopieren“ ist gesperrt, bis ein neuer Wert getippt wird (dann gibt es etwas zu kopieren).
  document.addEventListener("input", (ev) => {
    const input = ev.target;
    if (!input || !input.id) return;
    const btn = document.querySelector('[data-copy="' + input.id + '"][data-stored]');
    if (!btn) return;
    const empty = !input.value;
    btn.disabled = empty;
    if (empty) {
      btn.setAttribute("aria-disabled", "true");
      btn.title = "Gespeichert – nur neu setzen möglich (der Wert wird nie wieder angezeigt)";
    } else {
      btn.removeAttribute("aria-disabled");
      btn.removeAttribute("title");
    }
  });
  // Aufdecken und Kopieren über shared/copy.js (aria-pressed, Wieder-Maskieren nach 30 s, „Kopiert“ mit Ansage).
  // Die Knöpfe entstehen in vielen Bereichen (auch in billing.js, chat.js, m365.js, users.js): deshalb ein
  // Zuhörer am Dokument, der beim ersten Klick den stackReveal-Regler des Knopfs anlegt.
  const revealers = new WeakMap();
  document.addEventListener("click", (ev) => {
    const reveal = ev.target.closest("[data-reveal]");
    if (reveal) {
      if (revealers.has(reveal)) return; // stackReveal hört selbst weiter zu
      const input = document.getElementById(reveal.dataset.reveal);
      if (!input) return;
      const r = stackReveal(reveal, input);
      revealers.set(reveal, r);
      r.show();
      return;
    }
    const copy = ev.target.closest("[data-copy]");
    if (copy) {
      const input = document.getElementById(copy.dataset.copy);
      if (!input) return;
      if (!input.value) {
        toast("Nichts zu kopieren — gespeicherte Werte werden nicht angezeigt.", "warn");
        return;
      }
      stackCopy(copy, input.value, { announce: "In die Zwischenablage kopiert" });
    }
  });

  // --- Bereiche und Routen -----------------------------------------------------------------------
  // Gruppen, Titel, Einleitung und alte Adressen stehen in shared/settings-index.js (die eine Quelle,
  // auch für „Alle Apps“ und die Befehlspalette); hier steht nur, welche Funktion einen Bereich zeichnet.
  const IDX = window.stackSettingsIndex;
  const RENDERERS = {
    unternehmen: renderCompany, abrechnung: renderBilling, email: renderMail, chat: renderChat,
    benachrichtigungen: renderNotifyDefaults, benutzer: renderUsers, "benutzer/rollen": renderRoles,
    konto: renderKonto, m365: renderM365, kundenstamm: renderCustomersPage, apps: renderApps,
    system: renderSystem, protokoll: renderAudit, ereignisse: renderEvents,
  };
  // „needs“ eines Bereichs: nur, wenn der Server die Fähigkeit meldet (Rotationsprotokoll eingebunden).
  const NEEDS = { secretRotation: () => !!me.secretRotation };
  function visibleSections() {
    return IDX.SECTIONS.filter((s) => (!s.admin || me.isAdmin) && (!s.needs || (NEEDS[s.needs] && NEEDS[s.needs]())));
  }
  // Aktueller Bereich aus dem Hash. Alte Adressen (#/rollen, #/werkzeuge) lösen auf den neuen Bereich auf;
  // ein Bereich ohne Zugriff (kein Administrator) fällt auf den ersten sichtbaren zurück.
  function currentRoute() {
    const vis = visibleSections();
    const r = IDX.resolve(location.hash);
    const hit = r.section && vis.find((x) => x.id === r.section.id);
    if (hit) return { section: hit, rest: r.rest };
    // RA-01: eine Adresse, die es nicht gibt (oder deren Bereich du nicht sehen darfst), wird gemeldet statt
    // stumm umgeschaltet. Leere Adresse, „#“, „#/“ und der Sprunglink „#main“ sind keine Bereiche.
    const h = location.hash;
    const unknown = !!h && h !== "#" && h !== "#/" && h !== "#main";
    return { section: vis[0], rest: [], unknown, hidden: unknown && !!r.section };
  }
  function renderNav(active) {
    const vis = visibleSections();
    const layout = document.getElementById("layout");
    const nav = document.getElementById("side-nav");
    const sel = document.getElementById("nav-select");
    const single = vis.length < 2;
    layout.classList.toggle("no-nav", single);
    document.getElementById("nav-wrap").hidden = single;
    if (single) return;
    const groups = IDX.GROUPS.map((g) => ({ g, items: vis.filter((x) => x.group === g) })).filter((x) => x.items.length);
    nav.innerHTML = groups
      .map(({ g, items }) =>
        '<div class="side-nav-group"><p class="side-nav-title">' + escapeHtml(g) + "</p>" +
        items.map((x) => '<a class="side-nav-link' + (x.sub ? " is-sub" : "") + '" href="#/' + x.id + '"' + (x.id === active.id ? ' aria-current="page"' : "") + ">" + escapeHtml(x.title) + "</a>").join("") +
        "</div>")
      .join("");
    // Handy: die Leiste wird eine Auswahlliste, damit jeder Bereich ohne Seitwärtswischen erreichbar ist.
    sel.innerHTML = groups
      .map(({ g, items }) => '<optgroup label="' + escapeHtml(g) + '">' + items.map((x) => '<option value="' + x.id + '"' + (x.id === active.id ? " selected" : "") + ">" + (x.sub ? "› " : "") + escapeHtml(x.title) + "</option>").join("") + "</optgroup>")
      .join("");
  }
  // Offenes Seitenpanel eines Bereichs (Benutzer): Wechselt die Adresse auf einen anderen Bereich (Zurück-Taste,
  // Lesezeichen), muss das Panel zu und der Hintergrund-Overlay weg. Der Bereich meldet dafür eine Prüfung an:
  // Promise<boolean> (false = Nutzer will bleiben, dann kehrt die Adresse zurück). `confirmed`: die
  // Verwerfen-Rückfrage der Navigationsleiste ist schon beantwortet, nicht noch einmal fragen.
  let activeRoute = null;
  let leaveGuard = null;
  let leaveConfirmed = false;
  // Lehnt der Nutzer die Rückfrage ab, wird die Navigation ZURÜCKGENOMMEN (history.go) und nicht der
  // angesteuerte Verlaufseintrag überschrieben: sonst stünde der Verlauf einen Schritt zu weit hinten,
  // und ein zweites Zurück verließe die Einstellungen ohne Rückfrage. Dafür trägt jeder Eintrag dieser
  // Seite in history.state eine laufende Nummer (settingsPos); ein Eintrag ohne Nummer ist neu (Link).
  let histPos = 0;
  let restoring = false;
  let guardBusy = false;
  function entryPos() {
    const s = history.state;
    return s && typeof s.settingsPos === "number" ? s.settingsPos : null;
  }
  function stampEntry() {
    const pos = entryPos();
    if (pos !== null) {
      histPos = pos;
      return;
    }
    histPos += 1;
    history.replaceState(Object.assign({}, history.state || {}, { settingsPos: histPos }), "", location.href);
  }
  // Schritte, die vom angesteuerten Eintrag zurück zum bisherigen führen.
  function stepsToUndo(from, to) {
    return to === null ? -1 : from - to;
  }
  async function route() {
    const { section, rest, unknown, hidden } = currentRoute();
    if (unknown && window.stackShell && typeof window.stackShell.unknownRoute === "function") {
      // Schon ein Bereich offen: dort bleiben, ohne ihn neu zu zeichnen (ungespeicherte Eingaben bleiben).
      // Sonst auf den ersten sichtbaren Bereich; der hashchange zeichnet ihn.
      const where = activeRoute ? "Du bleibst im aktuellen Bereich." : "Du siehst jetzt die Startansicht.";
      if (activeRoute) {
        // Adresse selbst zurückschreiben und den Eintrag nummerieren: unknownRoute findet dann die
        // richtige Adresse vor und zeigt nur den Hinweis. Mit location.replace bliebe ein Eintrag
        // ohne settingsPos, und eine spätere abgelehnte Rückfrage spränge im Verlauf daneben.
        history.replaceState(history.state, "", activeRoute.canonical);
        stampEntry();
      }
      window.stackShell.unknownRoute({
        home: activeRoute ? activeRoute.canonical : "#/" + section.id,
        message: (hidden ? "Diesen Bereich darfst du nicht öffnen. " : "Diesen Bereich gibt es nicht. ") + where,
      });
      return;
    }
    // Alte Adresse → neue, ohne den Verlauf zu füllen.
    const canonical = "#/" + section.id + (rest.length ? "/" + rest.join("/") : "");
    if (restoring) {
      // Rückweg einer abgelehnten Navigation: der Bereich steht noch, nichts neu zeichnen.
      restoring = false;
      if (activeRoute && canonical === activeRoute.canonical) return;
    }
    if (activeRoute && leaveGuard && section.id !== activeRoute.id) {
      // Eine Rückfrage steht schon offen (noch ein Zurück währenddessen): ihr Ergebnis entscheidet.
      if (guardBusy) return;
      const confirmed = leaveConfirmed;
      leaveConfirmed = false;
      const asked = location.hash;
      let leave;
      guardBusy = true;
      try {
        leave = await leaveGuard(confirmed);
      } finally {
        guardBusy = false;
      }
      if (!leave) {
        const steps = stepsToUndo(histPos, entryPos());
        if (steps) {
          restoring = true;
          history.go(steps);
        } else {
          history.replaceState(history.state, "", activeRoute.canonical);
        }
        return;
      }
      if (location.hash !== asked) {
        // Während der Rückfrage ging es weiter: die jetzt gültige Adresse zeichnen.
        leaveGuard = null;
        return route();
      }
    }
    leaveConfirmed = false;
    leaveGuard = null;
    activeRoute = { id: section.id, canonical };
    stampEntry();
    if (location.hash && location.hash !== canonical) history.replaceState(history.state, "", canonical);
    renderNav(section);
    // Tab-Titel je Unterreiter: das Protokoll hat zwei Ansichten unter einer H1.
    if (section.id === "protokoll" && location.hash.replace(/^#\/?/, "").split("/")[1] === "alle") titleEl.setAttribute("data-view-title", "Protokoll aller Apps");
    else titleEl.removeAttribute("data-view-title");
    titleEl.textContent = section.title;
    introEl.textContent = section.intro;
    actionsEl.innerHTML = "";
    view.innerHTML = loadingBox();
    try {
      await RENDERERS[section.id]();
    } catch (err) {
      view.innerHTML = '<div class="callout callout-danger">! ' + escapeHtml(err.status === 403 ? "Dieser Bereich ist Administratoren vorbehalten." : friendlyFetchError(err)) + "</div>";
    }
  }
  window.addEventListener("hashchange", route);
  // Ungespeicherte Änderungen (shared/save-bar.js): vor dem Bereichswechsel nachfragen.
  async function leaveOk() {
    if (!window.stackSaveBar || !window.stackSaveBar.isDirty()) return true;
    return window.stackDialog.confirm("Im aktuellen Bereich gibt es ungespeicherte Änderungen. Wirklich wechseln und sie verwerfen?", { title: "Änderungen verwerfen?", confirmLabel: "Verwerfen und wechseln" });
  }
  document.addEventListener("click", async (ev) => {
    const a = ev.target.closest && ev.target.closest(".side-nav-link");
    if (!a || !window.stackSaveBar || !window.stackSaveBar.isDirty()) return;
    ev.preventDefault();
    if (await leaveOk()) {
      if (a.getAttribute("href") !== location.hash) leaveConfirmed = true;
      location.hash = a.getAttribute("href");
    }
  });
  document.getElementById("nav-select").addEventListener("change", async (ev) => {
    const target = ev.target.value;
    if (await leaveOk()) location.hash = "#/" + target;
    else renderNav(currentRoute().section);
  });

  // --- Meine Rechte ---------------------------------------------------------------------------------
  // Die Benachrichtigungstabelle ist ins Profil gezogen (profile → Benachrichtigungen), damit es nur
  // eine persönliche Seite gibt. Hier bleibt, was nur settings weiß: die eigenen Rechte aus den Rollen.
  async function renderKonto() {
    view.innerHTML =
      '<div class="stack-lg"><section class="card stack"><h2>Persönliche Angaben und Benachrichtigungen</h2>' +
      '<p class="muted">Name, E-Mail-Adresse, Passwort, Abwesenheit und die Wahl, welche Ereignisse dich per E-Mail oder in der App erreichen, pflegst du in deinem Profil.</p>' +
      '<div class="form-actions"><a class="btn btn-primary" href="#" data-link="profile">Profil bearbeiten</a></div></section>' +
      '<section class="card stack" id="my-perms"><h2>Rechte in den Apps</h2><p class="muted">' + stackText.LOADING + "</p></section></div>";
    if (window.stack && typeof window.stack.apply === "function") window.stack.apply(view);
    await renderMyPermissions();
  }

  // Was darf ich? Aus den Rollen (Bereich „Rollen“ der Admins), sonst die Standardrechte.
  async function renderMyPermissions() {
    const box = document.getElementById("my-perms");
    if (!box) return;
    try {
      const p = await api("/api/me/permissions");
      const on = new Set(p.permissions);
      const intro = p.isAdmin
        ? "Du bist Administrator und darfst in allen Apps alles."
        : p.source === "rollen"
          ? "Deine Rollen: " + p.roles.map((n) => "„" + escapeHtml(n) + "“").join(", ") + ". Änderungen daran nimmt die Administration vor."
          : "Dir ist keine Rolle zugewiesen — es gelten die Rechte der Standard-Rolle.";
      const apps = p.isAdmin
        ? ""
        : p.catalog
            .map((a) => {
              const items = a.groups.flatMap((g) => g.perms).map((x) => "<li>" + (on.has(x.key) ? "✓ " : "– ") + escapeHtml(x.label) + "</li>");
              return '<details class="fold"><summary>' + escapeHtml(a.label) + " (" + a.groups.flatMap((g) => g.perms).filter((x) => on.has(x.key)).length + ")</summary><ul class=\"plain-list\">" + items.join("") + "</ul></details>";
            })
            .join("");
      box.innerHTML = "<h2>Rechte in den Apps</h2><p>" + intro + "</p>" + apps;
    } catch (err) {
      box.innerHTML = "<h2>Rechte in den Apps</h2><p class=\"muted\">Konnte nicht geladen werden.</p>";
    }
  }

  // --- Unternehmen ------------------------------------------------------------------------------
  const DAYS = [["mon", "Montag"], ["tue", "Dienstag"], ["wed", "Mittwoch"], ["thu", "Donnerstag"], ["fri", "Freitag"], ["sat", "Samstag"], ["sun", "Sonntag"]];
  function textField(name, label, value, opts) {
    const o = opts || {};
    const id = "f-" + name.replace(/\W/g, "-");
    // Der Hinweis hängt per aria-describedby am Feld (Vorlesehilfen sagen ihn beim Fokus an, auch neben einer
    // späteren Fehlermeldung — stackDialog.fieldError hängt seine Meldung dazu, ersetzt ihn nicht).
    const hintId = o.hint ? id + "-hint" : "";
    return (
      '<div class="field"><label for="' + id + '">' + escapeHtml(label) + (o.required ? " *" : "") + "</label>" +
      '<input id="' + id + '" name="' + name + '" type="' + (o.type || "text") + '" value="' + escapeHtml(value || "") + '"' +
      (o.autocomplete ? ' autocomplete="' + o.autocomplete + '"' : "") + (o.placeholder ? ' placeholder="' + escapeHtml(o.placeholder) + '"' : "") + (o.inputmode ? ' inputmode="' + o.inputmode + '"' : "") +
      (hintId ? ' aria-describedby="' + hintId + '"' : "") + ">" +
      (o.hint ? '<span class="hint" id="' + hintId + '">' + escapeHtml(o.hint) + "</span>" : "") +
      "</div>"
    );
  }
  // Logo hochladen/entfernen (eigene Anfragen, nicht Teil des Formulars „Speichern").
  function wireLogo() {
    const file = document.getElementById("logo-file");
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      if (!/^image\/(png|jpeg)$/.test(f.type)) { stackDialog.warn("Bitte ein PNG- oder JPEG-Bild wählen."); return; }
      if (f.size > 1024 * 1024) { stackDialog.warn("Das Logo ist größer als 1 MB."); return; }
      const res = await fetch("/api/company/logo", { method: "PUT", headers: { "content-type": f.type }, body: f });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { stackDialog.error(data.error || "Hochladen fehlgeschlagen."); return; }
      toast("Logo gespeichert.");
      await renderCompany();
    });
    const remove = document.getElementById("logo-remove");
    if (remove) remove.addEventListener("click", async () => {
      if (!(await stackDialog.confirm("Logo entfernen? PDFs erscheinen danach ohne Logo."))) return;
      try {
        await api("/api/company/logo", { method: "DELETE" });
        toast("Logo entfernt.");
        await renderCompany();
      } catch (err) {
        stackDialog.error(err.message);
      }
    });
  }

  // Eine Zeile „eigener freier Tag“ (von, bis, Bezeichnung) im Reiter Unternehmen.
  function freeDayRowHtml(d) {
    return '<div class="field-row" data-free-day>' +
      '<div class="field"><label>Von<input type="date" data-f="from" value="' + escapeHtml(d.from || "") + '"></label></div>' +
      '<div class="field"><label>Bis<input type="date" data-f="to" value="' + escapeHtml(d.to && d.to !== d.from ? d.to : "") + '"></label></div>' +
      '<div class="field"><label>Bezeichnung<input type="text" maxlength="80" data-f="label" value="' + escapeHtml(d.label || "") + '" placeholder="z. B. Betriebsurlaub"></label></div>' +
      '<div class="field"><button type="button" class="btn btn-ghost btn-sm" data-free-remove>Entfernen</button></div></div>';
  }
  function holidaysHtml(h) {
    const list = (h && h.list) || {};
    return Object.entries(list).map(([year, days]) => "<h3>" + escapeHtml(year) + '</h3><ul class="small">' +
      days.map((x) => "<li>" + escapeHtml(x.date.split("-").reverse().join(".")) + " — " + escapeHtml(x.name) + "</li>").join("") + "</ul>").join("");
  }

  async function renderCompany() {
    const { company: c, brand, logo, holidays } = await api("/api/company");
    const hours = DAYS.map(([d, label]) => {
      const h = (c.hours && c.hours[d]) || { closed: true };
      return (
        '<tr data-day="' + d + '"><th scope="row">' + label + "</th>" +
        '<td><label class="check"><input type="checkbox" name="hours.' + d + '.closed"' + (h.closed ? " checked" : "") + "> geschlossen</label></td>" +
        '<td><label class="sr-only" for="h-' + d + '-from">' + label + " von</label><input id=\"h-" + d + '-from" name="hours.' + d + '.from" type="time" value="' + escapeHtml(h.from || "") + '"' + (h.closed ? " disabled" : "") + "></td>" +
        '<td><label class="sr-only" for="h-' + d + '-to">' + label + " bis</label><input id=\"h-" + d + '-to" name="hours.' + d + '.to" type="time" value="' + escapeHtml(h.to || "") + '"' + (h.closed ? " disabled" : "") + "></td>" +
        '<td><label class="sr-only" for="h-' + d + '-from2">' + label + " zweiter Block von</label><input id=\"h-" + d + '-from2" name="hours.' + d + '.from2" type="time" value="' + escapeHtml(h.from2 || "") + '"' + (h.closed ? " disabled" : "") + "></td>" +
        '<td><label class="sr-only" for="h-' + d + '-to2">' + label + " zweiter Block bis</label><input id=\"h-" + d + '-to2" name="hours.' + d + '.to2" type="time" value="' + escapeHtml(h.to2 || "") + '"' + (h.closed ? " disabled" : "") + "></td></tr>"
      );
    }).join("");
    view.innerHTML =
      '<form class="form-sections" id="company-form" novalidate>' +
      '<section class="card stack form-grid"><h2>Firma</h2>' +
      textField("name", "Firmenname", c.name, { required: true, autocomplete: "organization" }) +
      '<div class="field-row">' + textField("street", "Straße und Hausnummer", c.street, { autocomplete: "street-address" }) + "</div>" +
      '<div class="field-row">' + textField("zip", "PLZ", c.zip, { autocomplete: "postal-code", inputmode: "numeric" }) + textField("city", "Ort", c.city, { autocomplete: "address-level2" }) + textField("country", "Land", c.country, { autocomplete: "country-name" }) + "</div>" +
      '<div class="field-row">' + textField("phone", "Telefon", c.phone, { type: "tel", autocomplete: "tel" }) + textField("email", "E-Mail", c.email, { type: "email", autocomplete: "email" }) + "</div>" +
      '<div class="field-row">' + textField("website", "Website", c.website, { type: "url", autocomplete: "url", placeholder: "https://www.beispiel.de" }) + textField("vatId", "USt-ID", c.vatId, { placeholder: "DE123456789" }) + "</div>" +
      '<div class="field-row">' +
      textField("privacyUrl", "Datenschutzerklärung (URL)", c.privacyUrl, { type: "url", placeholder: "https://www.beispiel.de/datenschutz", hint: "Erscheint im Fuß des Kundenportals. Ohne Eintrag bleibt der Link dort weg." }) +
      textField("imprintUrl", "Impressum (URL)", c.imprintUrl, { type: "url", placeholder: "https://www.beispiel.de/impressum", hint: "Erscheint im Fuß des Kundenportals. Ohne Eintrag bleibt der Link dort weg." }) +
      "</div>" +
      "</section>" +
      '<section class="card stack" id="logo-card"><h2>Logo</h2>' +
      '<p class="muted small">Steht in allen PDFs und Druckansichten der Apps oben links (Leistungsnachweis, Einsatzprotokoll, IT-Dokumentation, Berichte). PNG oder JPEG, höchstens 1 MB; am besten ein breites Logo mit transparentem oder weißem Hintergrund.</p>' +
      '<div class="logo-preview" id="logo-preview">' + (logo && logo.set ? '<img src="/api/company/logo?v=' + escapeHtml(String(logo.updatedAt)) + '" alt="Aktuelles Logo">' : '<span class="muted">Noch kein Logo hinterlegt.</span>') + "</div>" +
      '<div class="cluster"><label class="btn btn-secondary" for="logo-file">Logo hochladen</label><input id="logo-file" type="file" accept="image/png,image/jpeg" class="sr-only" data-save-ignore>' +
      (logo && logo.set ? '<button type="button" class="btn btn-ghost" id="logo-remove">Entfernen</button>' : "") + "</div>" +
      "</section>" +
      '<section class="card stack is-full" id="hours-card"><h2>Geschäftszeiten und Feiertage</h2><p class="muted small">Gilt für alle Apps: SLA-Uhr und Planung im Service Desk, Hinweise im RMM. Zeitzone Europe/Berlin. Der zweite Block ist freiwillig, z. B. nach der Mittagspause.</p>' +
      '<div class="table-wrap"><table class="data-table hours-table" data-error-for="hours"><thead><tr><th scope="col">Tag</th><th scope="col">Status</th><th scope="col">von</th><th scope="col">bis</th><th scope="col">2. Block von</th><th scope="col">2. Block bis</th></tr></thead><tbody>' + hours + "</tbody></table></div>" +
      '<div class="hours-errors" data-error-for="hours.mon"></div>' +
      '<div class="field"><label for="f-holidayState">Bundesland (gesetzliche Feiertage)</label><select id="f-holidayState" name="holidayState">' +
      Object.entries((holidays && holidays.states) || {}).map(([code, name]) => '<option value="' + escapeHtml(code) + '"' + (c.holidayState === code ? " selected" : "") + ">" + escapeHtml(name) + "</option>").join("") +
      '</select><span class="hint">Feste und bewegliche Feiertage (Ostern, Pfingsten, Fronleichnam …) werden berechnet, ohne externen Dienst.</span></div>' +
      '<fieldset class="field-group"><legend>Eigene freie Tage</legend><div id="free-days" class="stack" data-error-for="freeDays">' + (c.freeDays || []).map(freeDayRowHtml).join("") + "</div>" +
      '<div class="toolbar"><button type="button" class="btn btn-ghost btn-sm" id="free-day-add">Freien Tag hinzufügen</button></div>' +
      '<p class="hint">Zum Beispiel 24.12. und 31.12. oder Betriebsurlaub als Zeitraum. „Bis“ leer heißt nur dieser Tag.</p></fieldset>' +
      '<details class="fold is-plain"><summary>Gesetzliche Feiertage ansehen</summary><div class="fold-body">' + holidaysHtml(holidays) + "</div></details>" +
      "</section>" +
      '<section class="card stack"><h2>Absender für Mails</h2>' +
      textField("senderName", "Absendername", c.senderName, { hint: "Steht in jeder Mail als Absender, z. B. „Muster IT Service“." }) +
      '<div class="field"><label for="f-signature">E-Mail-Signatur</label><textarea id="f-signature" name="signature" rows="5">' + escapeHtml(c.signature || "") + '</textarea><span class="hint">Nur Text. Die einzige Signatur des Stacks: Ticketantworten, Eingangsbestätigungen und Lösungsmeldungen im Service Desk und alle anderen Apps hängen sie an. Platzhalter: <code>{{techniker.name}}</code>, <code>{{techniker.email}}</code>, <code>{{techniker.telefon}}</code>, <code>{{techniker.mobil}}</code> — gefüllt mit der antwortenden bzw. zuständigen Person (Telefon/Mobil nur mit Freigabe in „Mein Profil“). Eine Zeile, deren Platzhalter alle leer bleiben, fällt weg.</span></div>' +
      "</section>" +
      '<section class="card stack"><h2>Marke und Domain</h2><p class="muted small">Kommen aus der Installation (.env) und lassen sich hier nicht ändern.</p>' +
      '<dl class="facts"><div class="fact"><dt>Marke</dt><dd>' + escapeHtml(brand.brandName) + '</dd></div><div class="fact"><dt>Domain</dt><dd class="mono">' + escapeHtml(brand.domain) + "</dd></div></dl>" +
      "</section>" +
      '<p class="form-error flash flash-error" hidden></p>' +
      "</form>";
    const form = document.getElementById("company-form");
    wireLogo();
    form.querySelectorAll('input[name$=".closed"]').forEach((cb) =>
      cb.addEventListener("change", () => {
        const row = cb.closest("tr");
        row.querySelectorAll('input[type="time"]').forEach((t) => {
          t.disabled = cb.checked;
          if (!cb.checked && !t.value && /\.(from|to)$/.test(t.name)) t.value = t.name.endsWith(".from") ? "08:00" : "17:00";
        });
      })
    );
    const freeList = document.getElementById("free-days");
    const changed = () => form.dispatchEvent(new Event("input", { bubbles: true }));
    const wireFreeDay = (row) => row.querySelector("[data-free-remove]").addEventListener("click", () => { row.remove(); changed(); });
    freeList.querySelectorAll("[data-free-day]").forEach(wireFreeDay);
    document.getElementById("free-day-add").addEventListener("click", () => {
      freeList.insertAdjacentHTML("beforeend", freeDayRowHtml({}));
      wireFreeDay(freeList.lastElementChild);
      freeList.lastElementChild.querySelector("input").focus();
    });
    const save = async () => {
      const f = new FormData(form);
      const body = { hours: {}, holidayState: f.get("holidayState") || "BW", freeDays: [] };
      freeList.querySelectorAll("[data-free-day]").forEach((row) => {
        const [from, to, label] = ["from", "to", "label"].map((k) => row.querySelector('[data-f="' + k + '"]').value.trim());
        if (from || to || label) body.freeDays.push({ from, to: to || from, label });
      });
      ["name", "street", "zip", "city", "country", "phone", "email", "website", "privacyUrl", "imprintUrl", "vatId", "senderName", "signature"].forEach((k) => { body[k] = f.get(k) || ""; });
      DAYS.forEach(([d]) => {
        const val = (k) => form.querySelector('[name="hours.' + d + "." + k + '"]').value;
        body.hours[d] = { closed: !!form.querySelector('[name="hours.' + d + '.closed"]').checked, from: val("from"), to: val("to"), from2: val("from2"), to2: val("to2") };
      });
      stackDialog.clearFieldError(form);
      try {
        await api("/api/company", { method: "PUT", body });
        toast("Unternehmensdaten gespeichert.");
        await renderCompany();
      } catch (err) {
        // Geschäftszeiten-Fehler an die Tageszeile hängen.
        let mapped = null;
        if (err.fields) {
          mapped = {};
          Object.entries(err.fields).forEach(([k, v]) => { mapped[k.startsWith("hours.") ? k + ".from" : k] = v; });
        }
        reportError(form, err, mapped);
        throw err; // die Leiste bleibt offen
      }
    };
    window.stackSaveBar.attach(form, { onSave: save, onDiscard: () => renderCompany() });
  }

  // --- E-Mail-Konnektor -------------------------------------------------------------------------
  let mailState = null;
  function kindLabel(kind) {
    return kind === "smtp" ? "SMTP/IMAP" : kind === "m365" ? "Microsoft 365" : "keiner";
  }
  function mailStatusCard(v) {
    const st = v.status;
    const rt = v.runtime || {};
    // Rohe Serverfehler (englisch, mit Codes) erst in Anwendersprache, das Original als Detail. Ein Sendefehler,
    // der älter ist als der letzte erfolgreiche Versand, ist erledigt und bleibt weg.
    const friendly = (window.settingsMailErrors && window.settingsMailErrors.friendlyMailError) || ((m) => ({ text: "", raw: m }));
    const errLine = (label, msg, at, okAt) => {
      if (!msg || (okAt && at && okAt > at)) return "";
      const f = friendly(msg);
      return '<div class="fact"><dt>' + label + '</dt><dd><span class="badge st-crit">! Fehler</span> ' +
        (f.text ? escapeHtml(f.text) + ' <span class="muted small">(' + fmtDate(at) + ')</span><details class="fold is-plain"><summary class="small">Meldung des Servers</summary><div class="fold-body"><code class="small">' + escapeHtml(f.raw) + "</code></div></details>"
          : escapeHtml(f.raw) + ' <span class="muted small">(' + fmtDate(at) + ")</span>") + "</dd></div>";
    };
    return (
      '<section class="card stack" aria-labelledby="mail-status-h"><h2 id="mail-status-h">Status</h2><dl class="facts">' +
      '<div class="fact"><dt>Konnektor</dt><dd>' + stateBadge(st.configured, "eingerichtet: " + kindLabel(st.kind), "nicht eingerichtet") + "</dd></div>" +
      (st.from ? '<div class="fact"><dt>Absender</dt><dd>' + escapeHtml((v.senderName ? v.senderName + " " : "") + "<" + st.from + ">") + "</dd></div>" : "") +
      '<div class="fact"><dt>Zuletzt gesendet</dt><dd>' + fmtDate(rt.lastSentAt) + "</dd></div>" +
      '<div class="fact"><dt>Eingang Service Desk</dt><dd>' + (v.inboundLockedByEnv ? '<span class="badge badge-info">• durch Umgebung belegt</span>' : stateBadge(st.inbound, "aktiv", "aus")) + (rt.lastFetchAt ? ' <span class="muted small">zuletzt abgeholt ' + fmtDate(rt.lastFetchAt) + "</span>" : "") + "</dd></div>" +
      '<div class="fact"><dt>Letzter Verbindungstest</dt><dd>' + (rt.lastVerifiedAt ? "✓ " + fmtDate(rt.lastVerifiedAt) : "—") + "</dd></div>" +
      errLine("Letzter Sendefehler", rt.lastSendError, rt.lastSendErrorAt, rt.lastSentAt) +
      errLine("Letzter Abruffehler", rt.lastFetchError, rt.lastFetchErrorAt) +
      errLine("Letzter Testfehler", rt.lastVerifyError, rt.lastVerifyErrorAt) +
      '<div class="fact"><dt>Verschlüsselung</dt><dd>' + encryptionBadge(v.encryption) + "</dd></div>" +
      ((v.inboundSkipped || []).length
        ? '<div class="fact"><dt>Übersprungene Eingangsmails</dt><dd><span class="badge st-warn">! ' + v.inboundSkipped.length + ' übersprungen</span> <a href="#skipped-h">Liste ansehen</a></dd></div>'
        : "") +
      '</dl><p class="test-result" role="status" aria-live="polite"></p></section>'
    );
  }
  // Zustand der Verschlüsselung — Zeichen + Wort, nie nur Farbe.
  function encryptionBadge(e) {
    if (!e) return "—";
    if (e.level === "error") return '<span class="badge st-crit">! Problem</span>';
    if (e.locked) return '<span class="badge st-warn">! Werte unlesbar</span>';
    if (e.rotationPending) return '<span class="badge st-warn">! Umschlüsselung ausstehend</span>';
    return '<span class="st-text st-ok is-quiet">✓ verschlüsselt</span> <span class="muted small">mit Schlüssel ' + escapeHtml(e.activeKid || "") + "</span>";
  }
  function encryptionCallout(e) {
    if (!e || e.level === "ok") return "";
    const cls = e.level === "error" ? "callout-danger" : "callout-warn";
    return '<div class="callout ' + cls + '">! ' + e.messages.map(escapeHtml).join("<br>") + "</div>";
  }
  function encryptionCard(e) {
    if (!e) return "";
    const inv = e.inventory || {};
    const last = e.lastRekey;
    return (
      '<details class="fold" id="encryption-card"' + (e.level === "ok" ? "" : " open") + '><summary>Verschlüsselung der Geheimnisse <span class="fold-count">' + encryptionBadge(e) + "</span></summary>" +
      '<div class="fold-body stack"><p class="muted small">Passwörter und Schlüssel werden mit AES-256-GCM verschlüsselt gespeichert. Nach einem Schlüsseltausch (Anleitung: Betriebshandbuch „Schlüsselrotation“) werden alle Werte beim Neustart automatisch unter den neuen Schlüssel gebracht — oder hier von Hand.</p>' +
      '<dl class="facts">' +
      '<div class="fact"><dt>Aktiver Schlüssel</dt><dd>' + (e.activeKid ? "<code>" + escapeHtml(e.activeKid) + "</code>" : '<span class="badge st-crit">! fehlt</span>') + "</dd></div>" +
      '<div class="fact"><dt>Frühere Schlüssel</dt><dd>' + (e.retiredKids.length ? e.retiredKids.map((k) => "<code>" + escapeHtml(k) + "</code>").join(" ") : "keine") + "</dd></div>" +
      '<div class="fact"><dt>Gespeicherte Geheimnisse</dt><dd>' + (inv.total || 0) + " gesamt · " + (inv.active || 0) + " aktuell · " + ((inv.retired || 0) + (inv.legacy || 0)) + " ausstehend · " + (inv.unreadable || 0) + " unlesbar</dd></div>" +
      '<div class="fact"><dt>Letzte Umschlüsselung</dt><dd>' + (last ? fmtDate(last.at) + " · " + last.rekeyed + " umgeschlüsselt" + (last.failed ? ", " + last.failed + " nicht lesbar" : "") + ' <span class="muted small">(' + escapeHtml(last.actor) + ")</span>" : "—") + "</dd></div>" +
      "</dl>" +
      (e.level === "ok" && e.messages.length ? '<p class="muted small">• ' + e.messages.map(escapeHtml).join("<br>• ") + "</p>" : "") +
      '<div class="form-actions"><button type="button" class="btn btn-secondary" id="btn-rekey"' + (e.keyAvailable && e.pending ? "" : " disabled") + ">Jetzt umschlüsseln</button></div>" +
      "</div></details>"
    );
  }
  function skippedCard(list) {
    if (!list || !list.length) return "";
    return (
      '<section class="card stack" aria-labelledby="skipped-h"><h2 id="skipped-h">Übersprungene Eingangsmails</h2>' +
      '<p class="muted small">Diese Mails ließen sich nach drei Versuchen nicht an den Service Desk übergeben. Sie liegen weiter ungelesen im Postfach. „Erneut versuchen“ gibt ihnen beim nächsten Abruf (spätestens nach einer Minute) drei neue Versuche.</p>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Nachricht im Postfach</th><th scope="col">Versuche</th><th scope="col">Letzter Fehler</th><th scope="col">Zuletzt</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead><tbody>' +
      list
        .map((s) => "<tr><td><code>" + escapeHtml(s.key) + "</code></td><td>" + s.attempts + "</td><td>" + escapeHtml(s.lastError || "—") + '</td><td class="nowrap">' + fmtDate(s.lastAt) + '</td><td><button type="button" class="btn btn-ghost btn-sm" data-retry="' + escapeHtml(s.key) + '">Erneut versuchen</button></td></tr>')
        .join("") +
      "</tbody></table></div></section>"
    );
  }
  const M365_GUIDE =
    '<details class="fold"><summary>Einrichtung in Microsoft Entra ID (Anleitung)</summary><ol class="guide">' +
    "<li>Im Entra Admin Center unter <em>App-Registrierungen</em> → <em>Neue Registrierung</em> eine App anlegen (Name z. B. „Werkzeug-Stack Mail“, nur dieses Verzeichnis, <strong>keine</strong> Umleitungs-URI).</li>" +
    "<li>Auf der Übersichtsseite <em>Verzeichnis-ID (Mandant)</em> und <em>Anwendungs-ID (Client)</em> kopieren und hier eintragen.</li>" +
    "<li>Unter <em>Zertifikate &amp; Geheimnisse</em> einen <em>geheimen Clientschlüssel</em> erstellen und den <strong>Wert</strong> (nicht die ID) hier eintragen. Ablaufdatum notieren.</li>" +
    "<li>Unter <em>API-Berechtigungen</em> → <em>Microsoft Graph</em> → <em>Anwendungsberechtigungen</em>: <code>Mail.Send</code>, für den Eingang zusätzlich <code>Mail.ReadWrite</code>. Danach <em>Administratorzustimmung erteilen</em>.</li>" +
    "<li>Empfohlen: die App auf genau dieses Postfach begrenzen — per Exchange-Online-PowerShell <code>New-ApplicationAccessPolicy -AccessRight RestrictAccess -AppId &lt;Client-ID&gt; -PolicyScopeGroupId &lt;Postfach oder E-Mail-aktivierte Sicherheitsgruppe&gt;</code> oder mit <em>RBAC for Applications</em> (Management Scope + Rolle „Application Mail.Send“).</li>" +
    "<li>Speichern, dann „Verbindung testen“ und „Testmail an mich“.</li>" +
    "</ol></details>";

  // Antwort von tickets auf „nimmst du den zentralen Eingang an?" — nur zeigen, wenn es etwas zu
  // sagen gibt (tickets nicht eingerichtet oder nicht erreichbar).
  const TICKETS_REASONS = {
    "nicht-eingerichtet": appDisplayName("tickets") + " ist für den zentralen Eingang nicht eingerichtet (Dienst-Schlüssel fehlt) — Mails bleiben bis dahin ungelesen im Postfach.",
    "tickets-http-404": appDisplayName("tickets") + " lehnt " + appDisplayName("settings") + " ab — Dienst-Schlüssel (SERVICE_PUBKEYS) bei " + appDisplayName("tickets") + " und " + appDisplayName("settings") + " prüfen. Mails bleiben ungelesen.",
    "tickets-nicht-erreichbar": appDisplayName("tickets") + " ist gerade nicht erreichbar — Mails bleiben ungelesen und werden später übernommen.",
  };
  function ticketsHint(t, on) {
    if (!t || t.accepting === true || !on) return "";
    const text = TICKETS_REASONS[t.reason] || (t.accepting === false ? "tickets nimmt derzeit keine Mails an (" + t.reason + ")." : "");
    return text ? '<p class="callout callout-warn">! ' + escapeHtml(text) + "</p>" : "";
  }

  function mailForm(v) {
    const c = v.config || {};
    const s = c.smtp || { security: "starttls" };
    const i = c.imap || {};
    const m = c.m365 || {};
    const kind = c.kind || "none";
    const radio = (val, label) => '<label class="check"><input type="radio" name="kind" value="' + val + '"' + (kind === val ? " checked" : "") + "> " + label + "</label>";
    const secOpt = (val, label) => '<option value="' + val + '"' + (s.security === val ? " selected" : "") + ">" + label + "</option>";
    // Ältere Stände speichern bei IMAP nur das Häkchen `tls`.
    const imapSec = i.security || (i.tls === false ? "none" : "tls");
    const imapOpt = (val, label) => '<option value="' + val + '"' + (imapSec === val ? " selected" : "") + ">" + label + "</option>";
    return (
      '<form class="form-sections" id="mail-form" novalidate autocomplete="off">' +
      '<section class="card stack is-full"><h2>Art des Konnektors</h2>' +
      '<fieldset class="kind-choice" data-error-for="kind"><legend class="sr-only">Art des Konnektors</legend>' +
      radio("none", "Kein Konnektor") + radio("smtp", "SMTP/IMAP (eigener Mailserver)") + radio("m365", "Microsoft 365 (OAuth)") +
      "</fieldset>" +
      '<p class="muted small">Ein zentrales Postfach für den ganzen Stack. Apps, für die bei der Installation ein eigener Mailversand eingerichtet wurde, nutzen weiterhin diesen.</p>' +
      "</section>" +
      // SMTP / IMAP
      '<section class="card stack form-grid" data-kind="smtp"' + (kind === "smtp" ? "" : " hidden") + "><h2>Ausgang (SMTP)</h2>" +
      '<div class="field-row">' + textField("smtp.host", "Server", s.host, { placeholder: "smtp.firma.de" }) + textField("smtp.port", "Port", s.port, { inputmode: "numeric", placeholder: "587" }) + "</div>" +
      '<div class="field"><label for="f-smtp-security">Verschlüsselung</label><select id="f-smtp-security" name="smtp.security">' +
      secOpt("tls", "SSL/TLS (Port 465)") + secOpt("starttls", "STARTTLS (Port 587)") + secOpt("none", "keine") + "</select></div>" +
      '<label class="check plain-relay"' + (s.security === "none" ? "" : " hidden") + '><input type="checkbox" name="smtp.allowPlain"' + (s.allowPlain ? " checked" : "") + '> internes Relay ohne Verschlüsselung (nur im eigenen Netz)</label>' +
      '<div class="field-row">' + textField("smtp.user", "Benutzer", s.user, { autocomplete: "off" }) + "</div>" +
      secretField("smtp.password", "Passwort", s.password && s.password.set, "smtp.clearPassword") +
      textField("smtp.from", "Absenderadresse", s.from, { type: "email", placeholder: "service@firma.de", hint: "Der Absendername kommt aus „Unternehmen“." }) +
      "</section>" +
      '<section class="card stack" data-kind="smtp"' + (kind === "smtp" ? "" : " hidden") + "><h2>Eingang (IMAP, optional)</h2>" +
      '<label class="check"><input type="checkbox" name="imap.enabled"' + (i.enabled ? " checked" : "") + "> Eingang über IMAP abrufen</label>" +
      '<div class="stack imap-fields form-grid"' + (i.enabled ? "" : " hidden") + ">" +
      '<div class="field-row">' + textField("imap.host", "Server", i.host, { placeholder: "imap.firma.de" }) + textField("imap.port", "Port", i.port, { inputmode: "numeric", placeholder: "993" }) + "</div>" +
      '<div class="field"><label for="f-imap-security">Verschlüsselung</label><select id="f-imap-security" name="imap.security">' +
      imapOpt("tls", "SSL/TLS (Port 993)") + imapOpt("starttls", "STARTTLS (Port 143)") + imapOpt("none", "keine") + "</select></div>" +
      '<label class="check plain-imap"' + (imapSec === "none" ? "" : " hidden") + '><input type="checkbox" name="imap.allowPlain"' + (i.allowPlain ? " checked" : "") + "> internes Postfach ohne Verschlüsselung (nur im eigenen Netz)</label>" +
      '<div class="field-row">' + textField("imap.user", "Benutzer", i.user) + textField("imap.folder", "Ordner", i.folder || "INBOX") + "</div>" +
      textField("imap.dmarcFolder", "Ordner für DMARC-Berichte (optional)", i.dmarcFolder, { placeholder: "z. B. DMARC", hint: `Liegen hier die Sammelberichte (rua) der Mailanbieter, wertet ${STATUS_NAME} sie aus (Monitor-Art „DMARC-Berichte“). Mails in diesem Ordner werden als gelesen markiert, nie gelöscht.` }) +
      secretField("imap.password", "Passwort", i.password && i.password.set, "imap.clearPassword") +
      "</div></section>" +
      // Microsoft 365
      '<section class="card stack form-grid" data-kind="m365"' + (kind === "m365" ? "" : " hidden") + "><h2>Microsoft 365</h2>" +
      M365_GUIDE +
      '<div class="field-row">' + textField("m365.tenantId", "Verzeichnis-ID (Mandant)", m.tenantId, { placeholder: "GUID oder firma.onmicrosoft.com" }) + textField("m365.clientId", "Anwendungs-ID (Client)", m.clientId, { placeholder: "GUID" }) + "</div>" +
      secretField("m365.clientSecret", "Geheimer Clientschlüssel", m.clientSecret && m.clientSecret.set, "m365.clearSecret") +
      textField("m365.mailbox", "Postfach", m.mailbox, { type: "email", placeholder: "service@firma.de", hint: "UPN eines Benutzers oder ein freigegebenes Postfach." }) +
      '<label class="check"><input type="checkbox" name="m365.inbound"' + (m.inbound ? " checked" : "") + "> Posteingang lesen (braucht Mail.ReadWrite)</label>" +
      textField("m365.dmarcFolder", "Ordner für DMARC-Berichte (optional)", m.dmarcFolder, { placeholder: "z. B. DMARC", hint: `Liegen hier die Sammelberichte (rua) der Mailanbieter, wertet ${STATUS_NAME} sie aus (Monitor-Art „DMARC-Berichte“). Nachrichten in diesem Ordner werden als gelesen markiert, nie gelöscht. Braucht ebenfalls Mail.ReadWrite.` }) +
      "</section>" +
      // Service Desk
      '<section class="card stack" data-kind-any' + (kind === "none" ? " hidden" : "") + "><h2>Service Desk</h2>" +
      '<label class="check"><input type="checkbox" name="inboundToTickets"' + (c.inboundToTickets ? " checked" : "") + (v.inboundLockedByEnv ? " disabled" : "") + "> Eingehende Mails als Tickets übernehmen</label>" +
      (v.inboundLockedByEnv
        ? '<p class="callout">• Durch die Installation belegt: Der Service Desk ruft sein Postfach selbst ab. Ein zweiter Abruf ist gesperrt.</p>'
        : '<p class="muted small">Holt alle 60 Sekunden ungelesene Mails ab und legt daraus Tickets oder Kommentare an. Erst nach erfolgreicher Übernahme wird die Mail als gelesen markiert, gelöscht wird nie.</p>' +
          ticketsHint(v.ticketsInbound, c.inboundToTickets)) +
      "</section>" +
      '<p class="form-error flash flash-error" hidden></p>' +
      "</form>"
    );
  }
  // Vorgaben für Benachrichtigungen (vorher aufklappbar unter „E-Mail“, obwohl sie auch für „In der App“
  // gelten): jetzt ein eigener Bereich unter Kommunikation. Jede Zeile speichert sofort (Autosave + Hinweis).
  async function renderNotifyDefaults() {
    const d = await api("/api/notifications/defaults");
    const events = d.events;
    const groups = {};
    events.forEach((e) => { (groups[e.appLabel] = groups[e.appLabel] || []).push(e); });
    const cell = (e, inapp) => {
      const on = inapp ? e.inapp : e.mail;
      const id = (inapp ? "di-" : "d-") + e.event.replace(/\W/g, "-");
      const key = (inapp ? "inapp:" : "") + e.event;
      const label = (inapp ? "Vorgabe in der App: " : "Vorgabe per E-Mail: ") + e.label;
      return '<td class="nowrap"><label class="check"><input type="checkbox" id="' + id + '" data-default="' + escapeHtml(key) + '" aria-label="' + escapeHtml(label) + '"' + (on ? " checked" : "") + '> <span class="state-word">' + (on ? "an" : "aus") + "</span></label></td>";
    };
    const rows = Object.entries(groups)
      .map(([app, list]) =>
        '<tr class="group-row"><th colspan="3" scope="colgroup">' + escapeHtml(app) + "</th></tr>" +
        list.map((e) => "<tr><td>" + escapeHtml(e.label) + '<div class="small muted">' + escapeHtml(e.audience) + "</div></td>" + cell(e, false) + cell(e, true) + "</tr>").join(""))
      .join("");
    view.innerHTML =
      '<section class="card stack"><h2>Vorgaben für alle</h2>' +
      '<p class="muted">' + events.filter((e) => e.mail).length + " von " + events.length + " Ereignissen gehen per E-Mail, " + events.filter((e) => e.inapp).length + ' in die App (Posteingang der Glocke oben rechts). Gilt für alle, die selbst nichts gewählt haben; jeder ändert es für sich im <a href="#" data-link="profile">Profil</a> unter „Benachrichtigungen“. Änderungen wirken sofort.</p>' +
      (me.mailConfigured ? "" : '<div class="callout callout-warn">! Es ist noch kein E-Mail-Konnektor eingerichtet — E-Mails gehen erst nach der Einrichtung unter <a href="#/email">E-Mail</a> raus.</div>') +
      '<div class="table-wrap"><table class="data-table notify-table"><thead><tr><th scope="col">Ereignis</th><th scope="col">Per E-Mail</th><th scope="col">In der App</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
      "</section>";
    if (window.stack && typeof window.stack.apply === "function") window.stack.apply(view);
    view.querySelectorAll("[data-default]").forEach((cb) =>
      cb.addEventListener("change", async () => {
        try {
          await api("/api/notifications/defaults", { method: "PUT", body: { [cb.dataset.default]: cb.checked } });
          cb.parentElement.querySelector(".state-word").textContent = cb.checked ? "an" : "aus";
          toast("Vorgabe gespeichert.");
        } catch (err) {
          cb.checked = !cb.checked;
          toast(err.message, "danger");
        }
      })
    );
  }
  async function renderMail() {
    const v = await api("/api/mail");
    mailState = v;
    actionsEl.innerHTML =
      '<button type="button" class="btn btn-secondary" id="btn-verify">' + stackIcon("plug") + " Verbindung testen</button>" +
      '<button type="button" class="btn btn-secondary" id="btn-testmail">' + stackIcon("mail") + " Testmail an mich</button>";
    view.innerHTML =
      '<div class="stack-lg">' +
      encryptionCallout(v.encryption) +
      mailStatusCard(v) +
      skippedCard(v.inboundSkipped) +
      mailForm(v) +
      "</div>";
    wireMailForm();
    view.querySelectorAll("[data-retry]").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await api("/api/mail/inbound-skipped/retry", { method: "POST", body: { key: b.dataset.retry } });
          toast("Die Mail wird beim nächsten Abruf erneut versucht.");
          await renderMail();
        } catch (err) {
          b.disabled = false;
          stackDialog.error(err.message);
        }
      })
    );
    document.getElementById("btn-verify").addEventListener("click", (ev) => runMailAction(ev.currentTarget, "/api/mail/verify", "Verbindung wird geprüft …"));
    document.getElementById("btn-testmail").addEventListener("click", (ev) => runMailAction(ev.currentTarget, "/api/mail/test-send", "Testmail wird gesendet …"));
  }
  async function runRekey(ev) {
    const btn = ev.currentTarget;
    const ok = await stackDialog.confirm(
      "Alle gespeicherten Geheimnisse werden mit dem aktiven Schlüssel neu verschlüsselt. Vorher legt der Dienst eine Kopie der Datenbank an. Den alten Schlüssel erst aus SETTINGS_ENCRYPTION_KEYS_RETIRED entfernen, wenn keine Sicherung mehr ihn braucht.",
      { title: "Geheimnisse umschlüsseln?", confirmLabel: "Umschlüsseln" }
    );
    if (!ok) return;
    btn.disabled = true;
    try {
      const r = await api("/api/secrets/rekey", { method: "POST", body: {} });
      const res = r.result;
      if (res.failed) stackDialog.warn(res.rekeyed + " umgeschlüsselt, " + res.failed + " nicht lesbar — diese Werte blieben unverändert.");
      else toast(res.rekeyed + " Geheimnis(se) umgeschlüsselt.");
      await route();
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err.message);
    }
  }
  async function runMailAction(btn, url, busyText) {
    const out = view.querySelector(".test-result");
    btn.disabled = true;
    out.textContent = busyText;
    try {
      const r = await api(url, { method: "POST", body: {} });
      if (r.ok === false) throw Object.assign(new Error(r.error || "Fehlgeschlagen"), { data: r });
      out.innerHTML = '<span class="badge st-ok">✓ Erfolgreich</span> ' + escapeHtml(r.detail || (r.to ? "Testmail an " + r.to + " gesendet." : ""));
      toast(r.to ? "Testmail an " + r.to + " gesendet." : "Verbindung in Ordnung.");
    } catch (err) {
      const f = window.settingsMailErrors ? window.settingsMailErrors.friendlyMailError(err.message) : { text: "", raw: err.message };
      out.innerHTML = '<span class="badge st-crit">! Fehlgeschlagen</span> ' + escapeHtml(f.text || f.raw) + (f.text ? '<details class="fold is-plain"><summary class="small">Meldung des Servers</summary><div class="fold-body"><code class="small">' + escapeHtml(f.raw) + "</code></div></details>" : "");
    } finally {
      btn.disabled = false;
    }
  }
  function wireMailForm() {
    const form = document.getElementById("mail-form");
    const syncKind = () => {
      const kind = (form.querySelector('[name="kind"]:checked') || {}).value || "none";
      form.querySelectorAll("[data-kind]").forEach((s) => { s.hidden = s.dataset.kind !== kind; });
      form.querySelectorAll("[data-kind-any]").forEach((s) => { s.hidden = kind === "none"; });
    };
    form.querySelectorAll('[name="kind"]').forEach((r) => r.addEventListener("change", syncKind));
    const sec = form.querySelector('[name="smtp.security"]');
    sec.addEventListener("change", () => {
      form.querySelector(".plain-relay").hidden = sec.value !== "none";
      const port = form.querySelector('[name="smtp.port"]');
      if (!port.value || port.value === "587" || port.value === "465" || port.value === "25") port.value = sec.value === "tls" ? "465" : sec.value === "none" ? "25" : "587";
    });
    const imapSec = form.querySelector('[name="imap.security"]');
    imapSec.addEventListener("change", () => {
      form.querySelector(".plain-imap").hidden = imapSec.value !== "none";
      const port = form.querySelector('[name="imap.port"]');
      if (!port.value || port.value === "993" || port.value === "143") port.value = imapSec.value === "tls" ? "993" : "143";
    });
    const imapOn = form.querySelector('[name="imap.enabled"]');
    imapOn.addEventListener("change", () => { form.querySelector(".imap-fields").hidden = !imapOn.checked; });
    const save = async () => {
      const val = (n) => (form.querySelector('[name="' + n + '"]') || {}).value || "";
      const chk = (n) => !!(form.querySelector('[name="' + n + '"]') || {}).checked;
      const kind = (form.querySelector('[name="kind"]:checked') || {}).value || "none";
      const body = { kind, inboundToTickets: chk("inboundToTickets") };
      if (kind === "smtp") {
        body.smtp = { host: val("smtp.host"), port: val("smtp.port"), security: val("smtp.security"), allowPlain: chk("smtp.allowPlain"), user: val("smtp.user"), password: val("smtp.password"), from: val("smtp.from"), clearPassword: chk("smtp.clearPassword") };
        body.imap = { enabled: chk("imap.enabled"), host: val("imap.host"), port: val("imap.port"), security: val("imap.security"), allowPlain: chk("imap.allowPlain"), user: val("imap.user"), password: val("imap.password"), folder: val("imap.folder"), dmarcFolder: val("imap.dmarcFolder"), clearPassword: chk("imap.clearPassword") };
      }
      if (kind === "m365") {
        body.m365 = { tenantId: val("m365.tenantId"), clientId: val("m365.clientId"), clientSecret: val("m365.clientSecret"), mailbox: val("m365.mailbox"), inbound: chk("m365.inbound"), dmarcFolder: val("m365.dmarcFolder"), clearSecret: chk("m365.clearSecret") };
      }
      stackDialog.clearFieldError(form);
      try {
        try {
          await api("/api/mail", { method: "PUT", body });
        } catch (err) {
          // Sperre bei falschem Schlüssel: nur nach ausdrücklicher Bestätigung verwerfen und ersetzen.
          if (!(err.status === 409 && err.data && err.data.code === "key-mismatch")) throw err;
          const discard = await stackDialog.confirm(
            err.message + " Nur wenn der alte Schlüssel wirklich verloren ist: die unlesbaren Geheimnisse des Konnektors verwerfen und durch die eingegebenen ersetzen?",
            { title: "Schlüssel passt nicht", confirmLabel: "Verwerfen und speichern" }
          );
          if (!discard) throw new Error("abgebrochen");
          await api("/api/mail", { method: "PUT", body: Object.assign({}, body, { discardUnreadable: true }) });
        }
        toast("E-Mail-Konnektor gespeichert.");
        await renderMail();
      } catch (err) {
        if (err.message !== "abgebrochen") reportError(form, err);
        throw err; // die Leiste bleibt offen
      }
    };
    window.stackSaveBar.attach(form, { onSave: save, onDiscard: () => renderMail() });
  }

  // --- Benutzer (Teil B) ---------------------------------------------------------------------------
  let usersScript = null;
  function loadUsersScript() {
    if (window.settingsUsers) return Promise.resolve(true);
    if (!me.usersModule) return Promise.resolve(false);
    if (!usersScript) {
      usersScript = new Promise((resolve) => {
        const s = document.createElement("script");
        s.src = "/users.js?v=__BUILD__";
        s.onload = () => resolve(!!window.settingsUsers);
        s.onerror = () => resolve(false);
        document.body.appendChild(s);
      });
    }
    return usersScript;
  }
  // Rollen (Rechtegruppen): eigene Datei wie users.js, erst beim Öffnen des Reiters geladen.
  let rolesScript = null;
  function loadRolesScript() {
    if (window.settingsRoles) return Promise.resolve(true);
    if (!rolesScript) {
      rolesScript = new Promise((resolve) => {
        const s = document.createElement("script");
        s.src = "/roles.js?v=__BUILD__";
        s.onload = () => resolve(!!window.settingsRoles);
        s.onerror = () => resolve(false);
        document.body.appendChild(s);
      });
    }
    return rolesScript;
  }
  async function renderRoles() {
    if (!(await loadRolesScript())) {
      view.innerHTML = '<p class="field-error">Die Rollenverwaltung konnte nicht geladen werden.</p>';
      return;
    }
    window.settingsRoles.render(view, { api, escapeHtml, toast });
  }

  // Abrechnung (Exportvorlagen, Tiefe-Audit A3 Paket 2): eigene Datei wie roles.js.
  let billingScript = null;
  function loadBillingScript() {
    if (window.settingsBilling) return Promise.resolve(true);
    if (!billingScript) {
      billingScript = new Promise((resolve) => {
        const s = document.createElement("script");
        s.src = "/billing.js?v=__BUILD__";
        s.onload = () => resolve(!!window.settingsBilling);
        s.onerror = () => resolve(false);
        document.body.appendChild(s);
      });
    }
    return billingScript;
  }
  async function renderBilling() {
    if (!(await loadBillingScript())) {
      view.innerHTML = '<p class="field-error">Die Abrechnungsvorlagen konnten nicht geladen werden.</p>';
      return;
    }
    window.settingsBilling.render(view, { api, escapeHtml, toast, secretField, reportError, fmtDate });
  }

  // Chat-Kanäle (P14: Teams, Slack, Mattermost, generisch als dritter Benachrichtigungskanal): eigene
  // Datei wie billing.js, erst beim Öffnen des Reiters geladen.
  let chatScript = null;
  function loadChatScript() {
    if (window.settingsChat) return Promise.resolve(true);
    if (!chatScript) {
      chatScript = new Promise((resolve) => {
        const s = document.createElement("script");
        s.src = "/chat.js?v=__BUILD__";
        s.onload = () => resolve(!!window.settingsChat);
        s.onerror = () => resolve(false);
        document.body.appendChild(s);
      });
    }
    return chatScript;
  }
  async function renderChat() {
    if (!(await loadChatScript())) {
      view.innerHTML = '<p class="field-error">Die Kanäle konnten nicht geladen werden.</p>';
      return;
    }
    await window.settingsChat.render(view, { api, escapeHtml, toast, fmtDate, secretField, reportError, actionsEl });
  }

  // Microsoft 365 (App-Registrierung, Tenant je Kunde): eigene Datei wie roles.js.
  let m365Script = null;
  function loadM365Script() {
    if (window.settingsM365) return Promise.resolve(true);
    if (!m365Script) {
      m365Script = new Promise((resolve) => {
        const s = document.createElement("script");
        s.src = "/m365.js?v=__BUILD__";
        s.onload = () => resolve(!!window.settingsM365);
        s.onerror = () => resolve(false);
        document.body.appendChild(s);
      });
    }
    return m365Script;
  }
  async function renderM365() {
    if (!(await loadM365Script())) {
      view.innerHTML = '<p class="field-error">Der Bereich Microsoft 365 konnte nicht geladen werden.</p>';
      return;
    }
    const rest = location.hash.replace(/^#\/?/, "").split("/").slice(1).join("/");
    await window.settingsM365.render(view, { api, escapeHtml, toast, fmtDate, secretField, reportError }, rest);
  }

  // System (Rotationsstand der Geheimnisse): eigene Datei wie chat.js.
  let systemScript = null;
  function loadSystemScript() {
    if (window.settingsSystem) return Promise.resolve(true);
    if (!systemScript) {
      systemScript = new Promise((resolve) => {
        const s = document.createElement("script");
        s.src = "/system.js?v=__BUILD__";
        s.onload = () => resolve(!!window.settingsSystem);
        s.onerror = () => resolve(false);
        document.body.appendChild(s);
      });
    }
    return systemScript;
  }
  // Verschlüsselung der Geheimnisse (vorher doppelt unter „E-Mail“) gehört zur Schlüsselrotation.
  // Der Bereich steht jedem Administrator offen (sonst wäre „Jetzt umschlüsseln“ ohne Rotationsprotokoll
  // unerreichbar); der Rotationsstand kommt nur dazu, wenn der Server das Protokoll meldet.
  async function renderSystem() {
    const mail = await api("/api/mail").catch(() => null);
    view.innerHTML = '<div class="stack-lg"><div id="enc-box"></div><div id="rot-box"></div></div>';
    if (mail && mail.encryption) {
      document.getElementById("enc-box").innerHTML = encryptionCallout(mail.encryption) + encryptionCard(mail.encryption);
      const rekeyBtn = document.getElementById("btn-rekey");
      if (rekeyBtn) rekeyBtn.addEventListener("click", runRekey);
    }
    const rot = document.getElementById("rot-box");
    if (!me.secretRotation) {
      rot.innerHTML = '<p class="muted small">Der Rotationsstand erscheint hier, sobald das Rotationsprotokoll auf dem Server eingebunden ist.</p>';
      return;
    }
    if (!(await loadSystemScript())) {
      rot.innerHTML = '<p class="field-error">Der Rotationsstand konnte nicht geladen werden.</p>';
      return;
    }
    await window.settingsSystem.render(rot, { api, escapeHtml });
  }

  async function renderUsers() {
    const ok = await loadUsersScript();
    if (!ok || !window.settingsUsers || typeof window.settingsUsers.render !== "function") {
      view.innerHTML =
        '<div class="empty-state">' + stackIcon("users", 32) +
        "<h2>Benutzer</h2>" +
        "<p>Die Benutzerverwaltung ist in dieser Installation noch nicht eingerichtet. Bis dahin werden Benutzer und Gruppen im Authentik-Admin-Panel gepflegt.</p>" +
        '<p><a class="btn btn-secondary" href="#" data-link="admin" target="_blank" rel="noopener">Admin-Panel öffnen</a></p>' +
        "</div>";
      if (window.stack && typeof window.stack.apply === "function") window.stack.apply(view);
      return;
    }
    view.innerHTML = "";
    await window.settingsUsers.render(view, { setLeaveGuard: (fn) => { leaveGuard = fn; }, api, me, escapeHtml, toast, fmtDate, secretField, actionsEl, mailConfigured: me.mailConfigured });
  }

  // --- Apps und Kundenstamm ---------------------------------------------------------------------------
  // Das Verzeichnis entsteht aus shared/settings-index.js (dieselbe Quelle wie die Befehlspalette), nie von Hand.
  // Der Kundenstamm steht direkt hier (Server: /api/tools/customers → customers /api/internal/*). links.js löst nur
  // Hostlabels auf (data-link="app:x"), deshalb stack.url(app) + Hash-Route.
  function appHref(app, hash) {
    const base = window.stack && typeof window.stack.url === "function" ? window.stack.url(app) : "";
    return base ? base + "/" + (hash || "") : "#";
  }
  // Nachschlageseite statt Kartenraster (W3 RA-15): eine Zeile je App, aufklappbar; geöffnet zeigt sie die Einstellungen als
  // dichte Tabelle (Einstellung | wofür). Nichts ist vorgeöffnet — die Seite soll auf einen Blick sagen, welche App was hat.
  function appFold(slug, intro, items) {
    const name = appDisplayName(slug);
    const rows = items.map((i) => "<tr><th scope=\"row\"><a href=\"" + escapeHtml(i.href) + "\">" + escapeHtml(i.title) + "</a></th><td class=\"muted\">" + escapeHtml(i.desc) + "</td></tr>").join("");
    return (
      "<details class=\"fold\" id=\"app-" + escapeHtml(slug) + "\"><summary>" + escapeHtml(name) + " <span class=\"fold-count\">" + items.length + (items.length === 1 ? " Einstellung" : " Einstellungen") + "</span></summary>" +
      "<div class=\"fold-body stack\"><p class=\"muted small\">" + escapeHtml(intro) + "</p>" +
      "<div class=\"table-wrap\"><table class=\"data-table\"><caption class=\"sr-only\">Einstellungen von " + escapeHtml(name) + "</caption><tbody>" + rows + "</tbody></table></div></div></details>"
    );
  }
  async function renderApps() {
    const dir = IDX.appDirectory();
    const none = IDX.NO_SETTINGS.map((slug) => "<li><a href=\"" + escapeHtml(appHref(slug, "")) + "\">" + escapeHtml(appDisplayName(slug)) + "</a></li>").join("");
    view.innerHTML =
      "<div class=\"stack apps-dir\">" +
      appFold("customers", "Nummernkreis, Papierkorb-Frist, Tags und Zusatzfelder der Kundenakte.", [{ title: "Kundenstamm", href: "#/kundenstamm", desc: "steht hier in den Einstellungen" }]) +
      dir.map((a) => appFold(a.slug, a.intro, a.items.map((i) => ({ title: i.title, href: appHref(a.slug, i.hash), desc: i.desc })))).join("") +
      "<details class=\"fold\" id=\"app-none\"><summary>Ohne eigene Einstellungen <span class=\"fold-count\">" + IDX.NO_SETTINGS.length + " Apps</span></summary>" +
      "<div class=\"fold-body stack\"><p class=\"muted small\">Diese Apps richten sich nach Firma, Benutzern und Rollen und haben keine eigene Einstellungsseite.</p>" +
      "<ul class=\"tool-links\">" + none + "</ul></div></details>" +
      "</div>";
  }

  let customersTags = [];
  let customersColors = [];
  let customersFields = [];
  const FIELD_TYPE_LABELS = { text: "Text", multiline: "Mehrzeilig", number: "Zahl", date: "Datum", bool: "Ja/Nein", select: "Auswahl mit Werten", link: "Link" };
  async function renderCustomersPage() {
    view.innerHTML =
      '<section class="card stack" id="tool-customers" aria-labelledby="tool-customers-h">' +
      '<div class="card-head"><h2 id="tool-customers-h">Kundenakte</h2><a class="btn btn-ghost btn-sm" href="' + escapeHtml(appHref("customers", "")) + '">Kundenstamm öffnen</a></div>' +
      '<div id="customers-tool-body">' + loadingBox() + "</div>" +
      "</section>";
    await loadCustomersTool();
  }

  async function loadCustomersTool() {
    const body = document.getElementById("customers-tool-body");
    if (!body) return;
    let data;
    try {
      data = await api("/api/tools/customers");
    } catch (err) {
      body.innerHTML = '<div class="callout callout-danger">! Kundenstamm-Einstellungen konnten nicht geladen werden: ' + escapeHtml(err.message) + "</div>";
      return;
    }
    const s = data.settings;
    customersTags = data.tags;
    customersColors = s.tagColors || ["grau"];
    customersFields = data.fields || [];
    body.innerHTML =
      '<div class="tool-columns">' +
      '<form class="stack" id="customers-settings-form" novalidate>' +
      "<h3>Nummernkreis und Papierkorb</h3>" +
      '<p class="muted small">Jeder neue Kunde bekommt eine fortlaufende Nummer mit diesem Präfix. Vergebene Nummern bleiben unverändert und werden nie erneut vergeben.</p>' +
      textField("numberPrefix", "Präfix", s.numberPrefix, { placeholder: "K-", hint: "Nächste Nummer: " + s.nextNumberExample }) +
      '<div class="field"><label for="f-trashDays">Papierkorb-Frist (Tage)</label><input id="f-trashDays" name="trashDays" type="number" inputmode="numeric" min="' + s.trashDaysMin + '" max="' + s.trashDaysMax + '" step="1" value="' + escapeHtml(String(s.trashDays)) + '">' +
      '<span class="hint">Gelöschte Kunden werden nach so vielen Tagen endgültig gelöscht — systemweit, in allen Werkzeugen (' + s.trashDaysMin + "–" + s.trashDaysMax + ").</span></div>" +
      '<p class="form-error flash flash-error" hidden></p>' +
      "</form>" +
      '<div class="stack">' +
      "<h3>Tags</h3>" +
      '<p class="muted small">Tags ordnen Kunden nach Branche, Vertragsart oder Bedeutung. Die Farbe ist nur Beiwerk — gelesen wird der Name. Umbenennen und Löschen wirken auf alle Kunden mit diesem Tag.</p>' +
      '<form class="tag-new" id="tag-new-form" novalidate>' +
      '<div class="field"><label for="tag-new-name">Neuer Tag</label><input id="tag-new-name" name="name" maxlength="40" required></div>' +
      '<div class="field"><label for="tag-new-color">Farbe</label>' + colorSelect("tag-new-color", "grau") + "</div>" +
      '<button type="submit" class="btn btn-secondary">Anlegen</button>' +
      '<p class="form-error flash flash-error" hidden></p>' +
      "</form>" +
      '<div id="tag-list"></div>' +
      "</div>" +
      "</div>" +
      '<div class="stack mt-5">' +
      "<h3>Zusatzfelder</h3>" +
      '<p class="muted small">Eigene Felder für die Kundenakte (Karte „Weitere Angaben“). Der Schlüssel wird aus der Bezeichnung gebildet und bleibt danach fest, auch wenn die Bezeichnung sich ändert.</p>' +
      fieldNewFormHtml() +
      '<div id="field-list"></div>' +
      "</div>";
    wireCustomersSettings();
    renderTagList();
    wireFieldForm();
    renderFieldList();
  }

  function fieldTypeSelect(id, current) {
    return '<select id="' + id + '" name="type">' + Object.entries(FIELD_TYPE_LABELS).map(([v, l]) => '<option value="' + v + '"' + (v === current ? " selected" : "") + ">" + escapeHtml(l) + "</option>").join("") + "</select>";
  }

  function nextFieldOrder() {
    return customersFields.reduce((max, f) => Math.max(max, Number(f.order) || 0), 0) + 1;
  }

  function fieldNewFormHtml() {
    return (
      '<form class="tag-new" id="field-new-form" novalidate>' +
      '<div class="field"><label for="field-new-label">Bezeichnung</label><input id="field-new-label" name="label" maxlength="80" required></div>' +
      '<div class="field"><label for="field-new-type">Typ</label>' + fieldTypeSelect("field-new-type", "text") + "</div>" +
      '<div class="field" id="field-new-options-wrap" hidden><label for="field-new-options">Werte (eine Zeile je Wert)</label><textarea id="field-new-options" name="options" rows="3"></textarea></div>' +
      '<label class="check"><input type="checkbox" id="field-new-required" name="required"> Pflichtfeld</label>' +
      '<div class="field"><label for="field-new-order">Reihenfolge</label><input id="field-new-order" name="order" type="number" step="1" value="' + nextFieldOrder() + '"></div>' +
      '<button type="submit" class="btn btn-secondary">Feld anlegen</button>' +
      '<p class="form-error flash flash-error" hidden></p>' +
      "</form>"
    );
  }

  function wireFieldForm() {
    const form = document.getElementById("field-new-form");
    if (!form) return;
    const typeSel = form.elements.type;
    const optWrap = document.getElementById("field-new-options-wrap");
    const syncOptions = () => { optWrap.hidden = typeSel.value !== "select"; };
    typeSel.addEventListener("change", syncOptions);
    syncOptions();
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      stackDialog.clearFieldError(form);
      const label = form.elements.label.value.trim();
      if (!label) return stackDialog.fieldError(form, "Bitte eine Bezeichnung eingeben.", form.elements.label);
      const body = { label, type: typeSel.value, required: form.elements.required.checked, order: Number(form.elements.order.value) || 0 };
      if (typeSel.value === "select") body.options = form.elements.options.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      try {
        await api("/api/tools/customers/fields", { method: "POST", body });
        toast("Zusatzfeld „" + label + "“ angelegt.");
        await reloadFields();
        form.reset();
        syncOptions();
        document.getElementById("field-new-order").value = nextFieldOrder();
        form.elements.label.focus();
      } catch (err) {
        reportError(form, err);
      }
    });
  }

  async function reloadFields() {
    customersFields = (await api("/api/tools/customers")).fields || [];
    renderFieldList();
  }

  function sortedFields() {
    return [...customersFields].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || a.label.localeCompare(b.label, "de"));
  }

  const rowMenuBtn = (label) => (window.stackRowMenu ? window.stackRowMenu.buttonHtml(label) : "");

  function renderFieldList() {
    const list = document.getElementById("field-list");
    if (!list) return;
    const sorted = sortedFields();
    if (!sorted.length) {
      list.innerHTML = '<p class="muted">Noch keine Zusatzfelder angelegt.</p>';
      return;
    }
    list.innerHTML =
      '<ul class="list tag-rows">' +
      sorted.map((f, i) => (
        '<li class="list-row" data-row-menu="" data-index="' + i + '">' +
        '<span class="tag-row-main"><strong>' + escapeHtml(f.label) + '</strong>' +
        '<span class="muted small">' + escapeHtml(FIELD_TYPE_LABELS[f.type] || f.type) + (f.required ? ", Pflichtfeld" : "") + '</span>' +
        '<span class="muted small mono">' + escapeHtml(f.key) + '</span></span>' +
        '<span class="actions">' + rowMenuBtn("Aktionen für " + f.label) + '<span data-row-actions hidden>' +
        '<button type="button" class="btn btn-secondary btn-sm" data-field-edit="' + i + '">Bearbeiten</button>' +
        '<button type="button" class="btn btn-danger btn-sm" data-field-delete="' + i + '">Löschen</button>' +
        "</span></span></li>"
      )).join("") +
      "</ul>";
    list.querySelectorAll("[data-field-edit]").forEach((b) => b.addEventListener("click", () => editFieldRow(sorted, Number(b.dataset.fieldEdit))));
    list.querySelectorAll("[data-field-delete]").forEach((b) => b.addEventListener("click", () => deleteFieldDef(sorted[Number(b.dataset.fieldDelete)])));
  }

  function editFieldRow(list, i) {
    const f = list[i];
    const row = document.querySelector('#field-list [data-index="' + i + '"]');
    if (!f || !row) return;
    row.innerHTML =
      '<form class="tag-edit" novalidate>' +
      '<div class="field"><label for="field-edit-label-' + i + '">Bezeichnung</label><input id="field-edit-label-' + i + '" name="label" maxlength="80" required value="' + escapeHtml(f.label) + '"></div>' +
      '<div class="field"><label for="field-edit-type-' + i + '">Typ</label>' + fieldTypeSelect("field-edit-type-" + i, f.type) + "</div>" +
      '<div class="field" id="field-edit-options-wrap-' + i + '"' + (f.type === "select" ? "" : " hidden") + '><label for="field-edit-options-' + i + '">Werte (eine Zeile je Wert)</label><textarea id="field-edit-options-' + i + '" name="options" rows="3">' + escapeHtml((f.options || []).join("\n")) + "</textarea></div>" +
      '<label class="check"><input type="checkbox" name="required"' + (f.required ? " checked" : "") + '> Pflichtfeld</label>' +
      '<div class="field"><label for="field-edit-order-' + i + '">Reihenfolge</label><input id="field-edit-order-' + i + '" name="order" type="number" step="1" value="' + escapeHtml(String(f.order)) + '"></div>' +
      '<p class="muted small">Schlüssel: <span class="mono">' + escapeHtml(f.key) + '</span> (bleibt beim Bearbeiten unverändert)</p>' +
      '<button type="submit" class="btn btn-primary btn-sm">Speichern</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-cancel>Abbrechen</button>' +
      '<p class="form-error flash flash-error" hidden></p>' +
      "</form>";
    const form = row.querySelector("form");
    const typeSel = form.elements.type;
    const optWrap = document.getElementById("field-edit-options-wrap-" + i);
    typeSel.addEventListener("change", () => { optWrap.hidden = typeSel.value !== "select"; });
    form.elements.label.focus();
    const cancel = () => {
      renderFieldList();
      document.querySelector('#field-list [data-index="' + i + '"] [data-row-menu-btn]')?.focus();
    };
    form.querySelector("[data-cancel]").addEventListener("click", cancel);
    form.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.preventDefault(); cancel(); } });
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      stackDialog.clearFieldError(form);
      const body = { label: form.elements.label.value.trim(), type: typeSel.value, required: form.elements.required.checked, order: Number(form.elements.order.value) || 0 };
      if (typeSel.value === "select") body.options = form.elements.options.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      try {
        await api("/api/tools/customers/fields/" + encodeURIComponent(f.id), { method: "PUT", body });
        toast("Zusatzfeld gespeichert.");
        await reloadFields();
      } catch (err) {
        reportError(form, err);
      }
    });
  }

  async function deleteFieldDef(f) {
    if (!f) return;
    if (!(await stackDialog.confirm("Zusatzfeld „" + f.label + "“ löschen? Bereits gespeicherte Werte werden beim nächsten Speichern der Kundenakte entfernt."))) return;
    try {
      await api("/api/tools/customers/fields/" + encodeURIComponent(f.id), { method: "DELETE" });
      toast("Zusatzfeld „" + f.label + "“ gelöscht.");
      await reloadFields();
    } catch (err) {
      toast(err.message, "danger");
    }
  }

  // Der Schlüssel bleibt „gruen“ (Daten, CSS-Klasse tag-gruen); angezeigt wird das deutsche Wort.
  const COLOR_LABELS = { grau: "Grau", blau: "Blau", gruen: "Grün", gelb: "Gelb", rot: "Rot" };
  function colorSelect(id, current) {
    return '<select id="' + id + '" name="color">' + customersColors.map((c) => '<option value="' + escapeHtml(c) + '"' + (c === current ? " selected" : "") + ">" + escapeHtml(COLOR_LABELS[c] || c) + "</option>").join("") + "</select>";
  }

  function wireCustomersSettings() {
    const form = document.getElementById("customers-settings-form");
    const save = async () => {
      stackDialog.clearFieldError(form);
      try {
        await api("/api/tools/customers/settings", {
          method: "PUT",
          body: { numberPrefix: form.elements.numberPrefix.value, trashDays: Number(form.elements.trashDays.value) },
        });
        toast("Kundenstamm-Einstellungen gespeichert.");
        await loadCustomersTool();
      } catch (err) {
        reportError(form, err);
        throw err;
      }
    };
    window.stackSaveBar.attach(form, { onSave: save, onDiscard: () => loadCustomersTool() });
    const tagForm = document.getElementById("tag-new-form");
    tagForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      stackDialog.clearFieldError(tagForm);
      const name = tagForm.elements.name.value.trim();
      if (!name) return stackDialog.fieldError(tagForm, "Bitte einen Namen eingeben.", tagForm.elements.name);
      try {
        await api("/api/tools/customers/tags", { method: "POST", body: { name, color: tagForm.elements.color.value } });
        toast("Tag „" + name + "“ angelegt.");
        await reloadTags();
        tagForm.reset();
        tagForm.elements.name.focus();
      } catch (err) {
        reportError(tagForm, err);
      }
    });
  }

  async function reloadTags() {
    customersTags = (await api("/api/tools/customers")).tags;
    renderTagList();
  }

  function renderTagList() {
    const list = document.getElementById("tag-list");
    if (!list) return;
    if (!customersTags.length) {
      list.innerHTML = '<p class="muted">Noch keine Tags angelegt.</p>';
      return;
    }
    list.innerHTML =
      '<ul class="list tag-rows">' +
      customersTags
        .map((t, i) =>
          '<li class="list-row" data-row-menu="" data-index="' + i + '">' +
          '<span class="tag-row-main"><span class="chip tag-' + escapeHtml(t.color || "grau") + '">' + escapeHtml(t.name) + "</span>" +
          '<span class="muted small nowrap">' + t.count + (t.count === 1 ? " Kunde" : " Kunden") + "</span></span>" +
          '<span class="actions">' + rowMenuBtn("Aktionen für " + t.name) + '<span data-row-actions hidden>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-tag-edit="' + i + '">Bearbeiten</button>' +
          '<button type="button" class="btn btn-danger btn-sm" data-tag-delete="' + i + '">Löschen</button>' +
          "</span></span></li>"
        )
        .join("") +
      "</ul>";
    list.querySelectorAll("[data-tag-edit]").forEach((b) => b.addEventListener("click", () => editTagRow(Number(b.dataset.tagEdit))));
    list.querySelectorAll("[data-tag-delete]").forEach((b) => b.addEventListener("click", () => deleteTag(customersTags[Number(b.dataset.tagDelete)])));
  }

  // Bearbeiten direkt in der Zeile: Name + Farbe, Speichern/Abbrechen. Escape bricht ab.
  function editTagRow(i) {
    const t = customersTags[i];
    const row = document.querySelector('#tag-list [data-index="' + i + '"]');
    if (!t || !row) return;
    row.innerHTML =
      '<form class="tag-edit" novalidate>' +
      '<div class="field"><label for="tag-edit-name-' + i + '">Name</label><input id="tag-edit-name-' + i + '" name="name" maxlength="40" required value="' + escapeHtml(t.name) + '"></div>' +
      '<div class="field"><label for="tag-edit-color-' + i + '">Farbe</label>' + colorSelect("tag-edit-color-" + i, t.color || "grau") + "</div>" +
      '<button type="submit" class="btn btn-primary btn-sm">Speichern</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-cancel>Abbrechen</button>' +
      '<p class="form-error flash flash-error" hidden></p>' +
      "</form>";
    const form = row.querySelector("form");
    const nameInput = form.elements.name;
    nameInput.focus();
    nameInput.select();
    const cancel = () => {
      renderTagList();
      document.querySelector('#tag-list [data-index="' + i + '"] [data-row-menu-btn]')?.focus();
    };
    form.querySelector("[data-cancel]").addEventListener("click", cancel);
    form.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.preventDefault(); cancel(); } });
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      stackDialog.clearFieldError(form);
      try {
        await api("/api/tools/customers/tags/" + encodeURIComponent(t.name), { method: "PUT", body: { name: nameInput.value.trim(), color: form.elements.color.value } });
        toast("Tag gespeichert.");
        await reloadTags();
      } catch (err) {
        reportError(form, err);
      }
    });
  }

  async function deleteTag(t) {
    if (!t) return;
    const who = t.count ? " Er wird bei " + t.count + " Kunden entfernt." : "";
    if (!(await stackDialog.confirm("Tag „" + t.name + "“ löschen?" + who))) return;
    try {
      await api("/api/tools/customers/tags/" + encodeURIComponent(t.name), { method: "DELETE" });
      toast("Tag „" + t.name + "“ gelöscht.");
      await reloadTags();
      document.getElementById("tag-new-name")?.focus();
    } catch (err) {
      toast(err.message, "danger");
    }
  }

  // --- Protokoll --------------------------------------------------------------------------------
  const ACTION_LABELS = {
    "m365.app.update": "Microsoft 365: App-Registrierung geändert",
    "m365.app.verify": "Microsoft 365: Anmeldung getestet",
    "m365.demo": "Microsoft 365: Demo-Modus geschaltet",
    "m365.connect.demo": "Microsoft 365: Demo-Tenant verbunden",
    "m365.consent.link": "Microsoft 365: Zustimmungs-Link erzeugt",
    "m365.consent": "Microsoft 365: Zustimmung erhalten",
    "m365.consent.denied": "Microsoft 365: Zustimmung abgelehnt",
    "m365.tenant.manual": "Microsoft 365: Tenant-ID eingetragen",
    "m365.check": "Microsoft 365: Verbindung geprüft",
    "m365.enabled": "Microsoft 365: Abgleich geschaltet",
    "m365.disconnect": "Microsoft 365: Verbindung getrennt",
    "company.update": "Unternehmen geändert",
    "company.logo": "Firmenlogo geändert",
    "company.logo.delete": "Firmenlogo entfernt",
    "user.create": "Benutzer angelegt",
    "user.invite": "Einladung erzeugt",
    "user.update": "Benutzer geändert (Name, E-Mail)",
    "user.access": "App-Zugang geändert",
    "user.deactivate": "Benutzer deaktiviert",
    "user.activate": "Benutzer aktiviert",
    "user.reset-password": "Link zum Passwort-Festlegen erzeugt",
    "roles.create": "Rolle angelegt",
    "roles.update": "Rolle geändert",
    "roles.delete": "Rolle gelöscht",
    "roles.assign": "Rollen zugewiesen",
    "rolle.katalog-ergaenzt": "Rolle um neue Rechte ergänzt (automatisch)",
    "scope.user": "Kundenkreis eines Benutzers geändert",
    "scope.role": "Kundenkreis einer Rolle geändert",
    "chat.defaults": "Vorgaben für Kanäle geändert",
    "chat.channel.create": "Kanal angelegt",
    "chat.channel.update": "Kanal geändert",
    "chat.channel.delete": "Kanal gelöscht",
    "chat.channel.test": "Testnachricht an Kanal gesendet",
    "chat.channel.activate": "Kanal wieder aktiviert",
    "chat.channel.deactivate": "Kanal abgeschaltet",
    "chat.channel.disabled": "Kanal nach Fehlschlägen abgeschaltet (automatisch)",
    "chat.channel.import": "Kanal aus einer App übernommen",
    "billing.template.create": "Exportvorlage angelegt",
    "billing.template.update": "Exportvorlage geändert",
    "billing.template.delete": "Exportvorlage gelöscht",
    "billing.template.default": "Standard-Exportvorlage festgelegt",
    "billing.template.test": "Exportvorlage getestet",
    "billing.push": "Abrechnungslauf übertragen",
    "secrets.rekey": "Geheimnisse neu verschlüsselt",
    "mail.inbound.retry": "Eingangsmail erneut verarbeitet",
    "audit.central.redact": "Zentrales Protokoll: Eintrag geschwärzt",
    "mail.update": "E-Mail-Konnektor geändert",
    "mail.verify": "Verbindung getestet",
    "mail.test_send": "Testmail gesendet",
    "mail.inbound.rejected": "Eingangsmail abgelehnt",
    "mail.inbound.skipped": "Eingangsmail übersprungen",
    "mail.inbound.poison": "Eingangsmail nach 3 Fehlversuchen übersprungen",
    "events.retry": "Ereignisse erneut zugestellt",
    "notifications.defaults": "Benachrichtigungs-Vorgaben geändert",
    "tools.customers.settings": "Kundenstamm: Nummernkreis/Papierkorb geändert",
    "tools.customers.tag.create": "Kundenstamm: Tag angelegt",
    "tools.customers.tag.update": "Kundenstamm: Tag geändert",
    "tools.customers.tag.delete": "Kundenstamm: Tag gelöscht",
    "tools.customers.field.create": "Kundenstamm: Zusatzfeld angelegt",
    "tools.customers.field.update": "Kundenstamm: Zusatzfeld geändert",
    "tools.customers.field.delete": "Kundenstamm: Zusatzfeld gelöscht",
    "audit.central.verify": "Zentrales Protokoll: Kette geprüft",
    "audit.central.export": "Zentrales Protokoll: CSV exportiert",
  };
  // Unbekannte Codes nie roh anzeigen: erst diese Liste, dann die Wörterliste des zentralen Protokolls (protokoll.js),
  // zuletzt der Code selbst. Wer: „system“ und „dienst:<app>“ als Wort (W3, Protokoll in Klartext).
  const actionText = (code) => ACTION_LABELS[code] || (window.settingsProtokoll && window.settingsProtokoll.actionLabel ? window.settingsProtokoll.actionLabel(code) : code);
  const actorText = (actor) => (window.settingsProtokoll && window.settingsProtokoll.actorLabel ? window.settingsProtokoll.actorLabel(actor) : actor);
  // Filterwert ist ein Präfix (Server: action LIKE '<wert>%'): „rol“ fasst roles.* und rolle.katalog-ergaenzt.
  const AUDIT_FILTERS = [["", "Alle"], ["user", "Benutzer"], ["rol", "Rollen"], ["scope", "Kundenkreis"], ["mail", "E-Mail"], ["company", "Unternehmen"], ["chat", "Kanäle"], ["billing", "Abrechnung"], ["notifications", "Benachrichtigungen"], ["tools", "Kundenstamm"], ["m365", "Microsoft 365"], ["audit", "Zentrales Protokoll"]];
  // Prüfläufe der Hash-Kette („Zentrales Protokoll: Kette geprüft“) verdrängten die echten Änderungen:
  // standardmäßig ausgeblendet, per Schalter wieder da.
  let auditShowChecks = false;
  const isCheckRun = (e) => e.action === "audit.central.verify";
  const auditShown = (list) => (auditShowChecks ? list : list.filter((e) => !isCheckRun(e)));
  function auditRows(entries) {
    return entries
      .map((e) => {
        const detail = e.before || e.after
          ? '<details class="fold is-plain"><summary>Details</summary><div class="fold-body"><div class="audit-diff">' +
            (e.before ? '<div><div class="small muted">vorher</div><pre>' + escapeHtml(JSON.stringify(e.before, null, 2)) + "</pre></div>" : "") +
            (e.after ? '<div><div class="small muted">nachher</div><pre>' + escapeHtml(JSON.stringify(e.after, null, 2)) + "</pre></div>" : "") +
            "</div></div></details>"
          : "—";
        return "<tr><td class=\"nowrap\">" + fmtDateSeconds(e.ts) + "</td><td>" + escapeHtml(actorText(e.actor)) + "</td><td>" + escapeHtml(actionText(e.action)) + "</td><td>" + escapeHtml(e.target || "—") + "</td><td>" + detail + "</td></tr>";
      })
      .join("");
  }
  // --- Karte „Ereignisse" (Ereignis-Rückgrat, 2026-10-01) ------------------------------------------
  // Je App: offen / tot / letzter Fehler der Outbox (über den Kundenstamm), die Abonnenten des
  // Kundenstamms und die letzten Abweisungen. Zustand immer mit Zeichen und Wort. „Erneut zustellen"
  // nur, wo es tote Ereignisse gibt (kein Knopf ins Leere).
  const EVENT_SOURCE_WORD = {
    live: "jetzt abgefragt",
    report: "letzte Meldung",
    none: "noch keine Meldung",
    off: "Ereignisse aus",
    unreachable: "nicht erreichbar",
  };
  function eventStateCell(p) {
    if (p.source === "none") return '<span class="badge">– keine Meldung</span>';
    if (p.source === "off") return '<span class="badge">– aus</span>';
    if (p.source === "unreachable") return '<span class="badge st-crit">✕ nicht erreichbar</span>';
    if (p.dead > 0) return '<span class="badge st-warn">! ' + p.dead + " nicht zugestellt</span>";
    if (p.pending > 0) return '<span class="badge badge-info">– ' + p.pending + " unterwegs</span>";
    return '<span class="st-text st-ok is-quiet">✓ zugestellt</span>';
  }
  // Anzeigename einer App aus der einen Namensliste (shared/links.js APP_NAMES), nie der Slug.
  function appDisplayName(slug) {
    const s = String(slug || "");
    return window.stack && typeof window.stack.appName === "function" ? window.stack.appName(s) || s : s;
  }
  function eventRow(p, kind) {
    const name = kind === "sub" ? "Zustellung an " + escapeHtml(appDisplayName(p.consumer)) : escapeHtml(p.label || appDisplayName(p.app));
    const key = kind === "sub" ? "customers" : p.app;
    const when = p.at ? fmtDate(p.at) + ' <span class="muted small">(' + escapeHtml(EVENT_SOURCE_WORD[p.source] || "") + (p.stale ? ", veraltet" : "") + ")</span>" : "—";
    const queued = p.retryRequestedAt ? ' <span class="muted small">Erneut zustellen vorgemerkt</span>' : "";
    const action = p.dead > 0
      ? '<button type="button" class="btn btn-secondary btn-sm" data-events-retry="' + escapeHtml(key) + '">Erneut zustellen</button>'
      : "";
    return '<tr><th scope="row">' + name + "</th><td>" + eventStateCell(p) + queued + "</td><td>" + (p.pending == null ? "—" : p.pending) + "</td><td>" + (p.dead == null ? "—" : p.dead) +
      "</td><td>" + escapeHtml(p.lastError || "—") + '</td><td class="nowrap">' + when + "</td><td>" + action + "</td></tr>";
  }
  function eventsCard(data) {
    const rows = (data.producers || []).map((p) => eventRow(p, "app")).join("") +
      (data.subscriptions || []).map((sub) => eventRow({ ...sub, source: "live", at: data.generatedAt }, "sub")).join("");
    const rejects = (data.rejects && data.rejects.items) || [];
    const rejectsHtml = rejects.length
      ? '<details class="fold"><summary>Abgewiesen in den letzten 24 Stunden: ' + ((data.rejects && data.rejects.last24h) || 0) + "</summary>" +
        '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Wann</th><th scope="col">App</th><th scope="col">Typ</th><th scope="col">Grund</th></tr></thead><tbody>' +
        rejects.map((r) => '<tr><td class="nowrap">' + fmtDateSeconds(r.at) + "</td><td>" + escapeHtml(appDisplayName(r.app)) + "</td><td>" + (r.typeLabel ? escapeHtml(r.typeLabel) + ' <span class="muted small">(<code>' + escapeHtml(r.type) + "</code>)</span>" : "<code>" + escapeHtml(r.type || "—") + "</code>") + "</td><td>" + escapeHtml(r.reason) + (r.count > 1 ? " (" + r.count + ")" : "") + "</td></tr>").join("") +
        "</tbody></table></div></details>"
      : "";
    return (
      '<section class="card stack" aria-labelledby="events-h"><h2 id="events-h">Ereignisse</h2>' +
      '<p class="muted small">Zustellung der Ereignisse (Zeitleiste, Webhooks) je App an den Kundenstamm und von dort an die Abonnenten. „Nicht zugestellt“ heißt: nach acht Versuchen aufgegeben oder abgewiesen. Ereignisse sind Anzeige, kein Protokoll.</p>' +
      (data.ok === false ? '<p class="callout callout-warn">! ' + escapeHtml(data.error || "Kundenstamm nicht erreichbar.") + "</p>" : "") +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">App</th><th scope="col">Zustand</th><th scope="col">Offen</th><th scope="col">Tot</th><th scope="col">Letzter Fehler</th><th scope="col">Stand</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead><tbody>' +
      rows +
      "</tbody></table></div>" + rejectsHtml + "</section>"
    );
  }
  function wireEventsCard(root) {
    root.querySelectorAll("[data-events-retry]").forEach((btn) => btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const r = await api("/api/events/retry", { method: "POST", body: { app: btn.dataset.eventsRetry } });
        toast(r.mode === "queued" ? "Vorgemerkt — die App stellt beim nächsten Abgleich erneut zu (spätestens in 5 Minuten)." : (r.revived || 0) + " Ereignis(se) erneut zur Zustellung freigegeben.");
        await renderEvents();
      } catch (err) {
        btn.disabled = false;
        toast(err.message, "danger");
      }
    }));
  }

  // Zwei Unteransichten: #/protokoll (Änderungen in den Einstellungen) und #/protokoll/alle
  // (zentrales Protokoll aller Apps mit Hash-Kette, public/protokoll.js).
  function auditSwitchHtml(active) {
    const btn = (id, label, hash) =>
      '<button type="button" class="seg-btn' + (active === id ? " is-active" : "") + '" aria-pressed="' + (active === id) + '" data-audit-view="' + hash + '">' + label + "</button>";
    return '<div class="toolbar audit-switch"><div class="segmented" role="group" aria-label="Protokoll">' +
      btn("settings", "Einstellungen", "#/protokoll") + btn("alle", "Alle Apps", "#/protokoll/alle") + "</div></div>";
  }
  function wireAuditSwitch() {
    view.querySelectorAll("[data-audit-view]").forEach((b) => b.addEventListener("click", () => { location.hash = b.dataset.auditView; }));
  }
  let protokollScript = null;
  function loadProtokollScript() {
    if (window.settingsProtokoll) return Promise.resolve(true);
    if (!protokollScript) {
      protokollScript = new Promise((resolve) => {
        const s = document.createElement("script");
        s.src = "/protokoll.js?v=__BUILD__";
        s.onload = () => resolve(!!window.settingsProtokoll);
        s.onerror = () => resolve(false);
        document.body.appendChild(s);
      });
    }
    return protokollScript;
  }
  async function renderCentralAudit() {
    if (!(await loadProtokollScript())) {
      view.innerHTML = auditSwitchHtml("alle") + '<p class="field-error">Das zentrale Protokoll konnte nicht geladen werden.</p>';
      wireAuditSwitch();
      return;
    }
    await window.settingsProtokoll.render(view, { api, toast, fmt: fmtDateSeconds }, auditSwitchHtml("alle"));
    wireAuditSwitch();
  }
  // Ereigniszustellung (vorher über dem Änderungsprotokoll versteckt): eigener Bereich unter System.
  async function renderEvents() {
    const events = await api("/api/events").catch((err) => ({ ok: false, error: err.message, producers: [], subscriptions: [] }));
    view.innerHTML = eventsCard(events);
    wireEventsCard(view);
  }
  async function renderAudit(filter) {
    if (location.hash.replace(/^#\/?/, "").split("/")[1] === "alle") return renderCentralAudit();
    await loadProtokollScript(); // Wörterliste für Codes ohne eigene Beschriftung
    const f = typeof filter === "string" ? filter : "";
    const data = await api("/api/audit?limit=100" + (f ? "&action=" + encodeURIComponent(f) : ""));
    let entries = data.entries;
    view.innerHTML =
      auditSwitchHtml("settings") +
      '<div class="toolbar"><label for="audit-filter" class="sr-only">Bereich</label><select id="audit-filter">' +
      AUDIT_FILTERS.map(([v, l]) => '<option value="' + v + '"' + (v === f ? " selected" : "") + ">" + l + "</option>").join("") +
      '</select><label class="check"><input type="checkbox" id="audit-checks"' + (auditShowChecks ? " checked" : "") + "> Prüfläufe der Hash-Kette zeigen</label></div>" +
      (auditShown(entries).length
        ? '<div class="table-wrap"><table class="data-table audit-table"><thead><tr><th scope="col">Wann</th><th scope="col">Wer</th><th scope="col">Was</th><th scope="col">Ziel</th><th scope="col">Vorher / nachher</th></tr></thead><tbody id="audit-body">' +
          auditRows(auditShown(entries)) +
          "</tbody></table></div>" +
          (entries.length >= 100 ? '<p><button type="button" class="btn btn-secondary" id="audit-more">Ältere laden</button></p>' : "")
        : '<div class="empty-state"><p>Noch keine Einträge.</p></div>');
    wireAuditSwitch();
    document.getElementById("audit-checks").addEventListener("change", (ev) => { auditShowChecks = ev.target.checked; renderAudit(f).catch((err) => toast(err.message, "danger")); });
    document.getElementById("audit-filter").addEventListener("change", (ev) => renderAudit(ev.target.value).catch((err) => toast(err.message, "danger")));
    const more = document.getElementById("audit-more");
    if (more) {
      more.addEventListener("click", async () => {
        const last = entries[entries.length - 1];
        const next = await api("/api/audit?limit=100&before=" + last.id + (f ? "&action=" + encodeURIComponent(f) : ""));
        entries = entries.concat(next.entries);
        document.getElementById("audit-body").insertAdjacentHTML("beforeend", auditRows(auditShown(next.entries)));
        if (next.entries.length < 100) more.remove();
      });
    }
  }

  // --- Start ------------------------------------------------------------------------------------
  api("/api/me")
    .then((data) => {
      me = data;
      route();
    })
    .catch((err) => {
      view.innerHTML = '<div class="callout callout-danger">! Einstellungen konnten nicht geladen werden: ' + escapeHtml(friendlyFetchError(err)) + "</div>";
    });
})();
