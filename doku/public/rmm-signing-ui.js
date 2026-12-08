// rmm-signing-ui.js — Signierte RMM-Befehle (Paket H2, Signaturformat v1: docs/rmm/signatur-format.md).
//
//   #/rmm/signierschluessel  Seite „Signierschlüssel“ (RMM › Konfiguration): eigene Schlüssel registrieren
//                            (WebAuthn: Windows Hello oder Sicherheitsschlüssel) und widerrufen; Admins sehen
//                            alle Schlüssel und die Vertrauensliste (exportieren, offline signieren, hochladen).
//   window.dokuSign          der Signierfluss für alle anderen Ansichten: app.js api() reicht jede Antwort
//                            „wartet auf Signatur“ (202) an complete(); Skriptversionen signiert signVersion().
//
// Geladen NACH app.js; api, escapeHtml, can, view, loadingHtml, setHeaderPath, meState kommen von dort.
// Signiert wird aus dem Klick heraus (navigator.credentials.get/create) — kein Inline-Script (CSP script-src 'self').
// Status immer mit Zeichen und Wort.
"use strict";

// ================================================================================================
// Rein (ohne DOM, getestet in doku/signing-ui.test.js)
// ================================================================================================
(function (root) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // Ergebnis der Prüfung auf dem Gerät (Format §4) — ab „warnen“ gezeigt.
  const STATE = {
    ok: ["status-ok", "✓", "Signatur gültig"],
    missing: ["status-warn", "!", "Signatur fehlt"],
    invalid: ["status-fail", "✕", "Signatur ungültig"],
    unknown_key: ["status-fail", "✕", "Schlüssel unbekannt oder widerrufen"],
    expired: ["status-warn", "!", "Signatur außerhalb der Gültigkeit"],
    mismatch: ["status-fail", "✕", "Signatur passt nicht zum Befehl"],
    no_trustlist: ["status-warn", "!", "Gerät hat keine Vertrauensliste"],
  };
  const MODE_WORDS = { off: "aus", warn: "warnen", enforce: "erzwingen" };

  function statusHtml(cls, sign, word) {
    return `<span class="${cls}"><span aria-hidden="true">${sign}</span> ${esc(word)}</span>`;
  }

  function deviceStateHtml(state) {
    const s = STATE[state];
    return s ? statusHtml(s[0], s[1], `Gerät: ${s[2]}`) : "";
  }

  // info = signature_info aus der Befehlsliste (lib/signing.js displayOf).
  function commandSignatureHtml(info) {
    if (!info) return "";
    const parts = [];
    if (info.signed) {
      const revoked = info.keyActive === false;
      parts.push(statusHtml(revoked ? "status-warn" : "status-ok", revoked ? "!" : "✓",
        `signiert von ${info.signedBy || "?"}, Schlüssel ${info.keyName || "?"}${revoked ? " (inzwischen widerrufen)" : ", geprüft"}`));
    } else if (info.required && info.mode && info.mode !== "off") {
      parts.push(statusHtml("status-unknown", "–", "unsigniert"));
    }
    if (info.state) parts.push(deviceStateHtml(info.state));
    return parts.length ? `<span class="cluster cmd-signature">${parts.join(" ")}</span>` : "";
  }

  // sig = versions[i].signature aus GET /api/rmm/scripts/:id (scripts-routes.js).
  function versionSignatureHtml(sig) {
    if (!sig || !sig.signed) return statusHtml("status-unknown", "–", "unsigniert");
    if (!sig.valid) return statusHtml("status-warn", "!", `Signatur ungültig — Schlüssel ${sig.keyName || "?"} widerrufen oder nicht in der Vertrauensliste`);
    return statusHtml("status-ok", "✓", `signiert von ${sig.signedBy || "?"}, Schlüssel ${sig.keyName || "?"}`);
  }

  // k = Schlüssel aus GET /api/rmm/signing-keys (trustlist: active | revoked | missing).
  function keyStateHtml(k) {
    if (k.revoked_at) return statusHtml("status-fail", "✕", "widerrufen");
    if (k.trustlist === "active") return statusHtml("status-ok", "✓", "aktiv, in der Vertrauensliste");
    if (k.trustlist === "revoked") return statusHtml("status-warn", "!", "aktiv, in der Liste widerrufen");
    return statusHtml("status-warn", "!", "aktiv, noch nicht in der Vertrauensliste");
  }

  // --- base64url und WebAuthn-Objekte ---------------------------------------------------------------
  function toB64url(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = "";
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function fromB64url(text) {
    const s = String(text || "").replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(s + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // Signaturobjekt (Format §3) aus der Antwort von navigator.credentials.get.
  function signatureObject(rawId, payload, response) {
    return {
      v: 1, kid: toB64url(rawId), payload,
      client_data: toB64url(response.clientDataJSON),
      authenticator_data: toB64url(response.authenticatorData),
      signature: toB64url(response.signature),
    };
  }

  // Optionen für navigator.credentials.get (Format §3): Challenge = SHA-256 der Nutzlast, nur eigene Schlüssel.
  function requestOptions(signing, challenge) {
    return {
      challenge, rpId: signing.rpId, timeout: 60000, userVerification: "required",
      allowCredentials: (signing.allowCredentials || []).map((id) => ({ type: "public-key", id: fromB64url(id) })),
    };
  }

  // Optionen für navigator.credentials.create aus der Serverantwort (Binärfelder base64url).
  function creationOptions(publicKey) {
    return {
      ...publicKey,
      challenge: fromB64url(publicKey.challenge),
      user: { ...publicKey.user, id: fromB64url(publicKey.user.id) },
      excludeCredentials: (publicKey.excludeCredentials || []).map((c) => ({ ...c, id: fromB64url(c.id) })),
    };
  }

  // Signierte Liste lesen: UTF-8, auch mit BOM; UTF-16 (Windows-PowerShell-Umleitung „>“) wird erkannt.
  function decodeTrustlistFile(buffer) {
    const b = new Uint8Array(buffer);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
    const text = new TextDecoder("utf-8").decode(b);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  }

  // Ergebnis der Signaturroute über die Antwort der anlegenden Route legen (die Aufrufer erwarten deren Form).
  function mergeResult(result, out) {
    const r = result || {};
    const o = out || {};
    return { ...r, ...o, id: o.id || r.id, status: o.status || r.status };
  }

  const dateText = (d, fmt) => (d ? (fmt ? fmt(d) : String(d)) : "–");

  function keysTableHtml(keys, { admin = false, user = "", fmt = null, canRevoke = true } = {}) {
    if (!keys.length) {
      return `<div class="empty-state"><h2>Noch kein Schlüssel</h2>
        <p>Registriere zwei Schlüssel: deinen Arbeitsplatz (Windows Hello) und einen Ersatz (zweites Gerät oder Sicherheitsschlüssel im Tresor).
          Ohne zweiten Schlüssel lässt sich „erzwingen“ nicht einschalten — ein verlorener Schlüssel sperrte sonst den Betrieb.</p></div>`;
    }
    return `<table class="data-table is-compact is-cards">
      <caption class="sr-only">Signierschlüssel</caption>
      <thead><tr><th scope="col">Name</th>${admin ? '<th scope="col">Benutzer</th>' : ""}<th scope="col">Zustand</th>
        <th scope="col">Registriert</th><th scope="col">Zuletzt benutzt</th><th scope="col">Kennung</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead>
      <tbody>${keys.map((k) => `<tr>
        <th scope="row" data-label="Name">${esc(k.name)}</th>
        ${admin ? `<td data-label="Benutzer">${esc(k.username)}</td>` : ""}
        <td data-label="Zustand">${keyStateHtml(k)}${k.revoked_at && k.revoked_reason ? `<div class="text-xs muted">${esc(k.revoked_reason)}</div>` : ""}</td>
        <td data-label="Registriert" class="text-xs">${esc(dateText(k.created_at, fmt))}</td>
        <td data-label="Zuletzt benutzt" class="text-xs">${esc(dateText(k.last_used_at, fmt))}</td>
        <td data-label="Kennung" class="mono">${esc(k.kidShort)}…</td>
        <td data-label="Aktion">${!k.revoked_at && canRevoke && (admin || k.username === user)
          ? `<button type="button" class="btn btn-ghost btn-sm" data-revoke="${Number(k.id)}" data-name="${esc(k.name)}">Widerrufen …</button>` : ""}</td>
      </tr>`).join("")}</tbody></table>`;
  }

  // Signierter Mindestmodus der Vertrauensliste (Review M3) als Zeichen und Wort.
  function minModeHtml(minMode) {
    if (minMode === "enforce") return statusHtml("status-ok", "✓", "erzwingen — nur Signiertes, auf allen Agenten ab 2.8");
    if (minMode === "warn") return statusHtml("status-warn", "!", "warnen — mindestens melden, auf allen Agenten ab 2.8");
    return statusHtml("status-unknown", "–", "aus — die Richtlinie entscheidet");
  }

  // t = overview.trustlist (lib/signing.js overview).
  function trustlistHtml(t, { fmt = null } = {}) {
    const facts = t.present ? `<dl class="facts-grid">
        <div><dt>Stand</dt><dd>${esc(dateText(t.generatedAt, fmt))}</dd></div>
        <div><dt>Hochgeladen</dt><dd>${esc(dateText(t.uploadedAt, fmt))} · ${esc(t.uploadedBy || "–")}</dd></div>
        <div><dt>Aktive Schlüssel</dt><dd>${Number(t.activeKeys)} von ${Number(t.totalKeys)}</dd></div>
        <div><dt>Mindestmodus (signiert)</dt><dd>${minModeHtml(t.minMode)}</dd></div>
        <div><dt>Stand für Agenten (ETag)</dt><dd class="mono">${esc(String(t.etag || "").replace(/"/g, "").slice(0, 12))}…</dd></div>
      </dl>`
      : `<p class="m-0">${statusHtml("status-warn", "!", "Noch keine Vertrauensliste hochgeladen")} — Agenten 2.8 prüfen in „erzwingen“ dann jede Signatur als ungültig.</p>`;
    const warn = [];
    if (t.invalid) warn.push(`Die gespeicherte Liste ist ungültig (${esc(t.invalid)}) — es gilt keine. Bitte neu signieren und hochladen.`);
    if (t.missing) warn.push(`${Number(t.missing)} ${t.missing === 1 ? "registrierter Schlüssel fehlt" : "registrierte Schlüssel fehlen"} in der Liste — erst nach dem nächsten Hochladen ${t.missing === 1 ? "kann er" : "können sie"} signieren.`);
    if (t.staleRevoked) warn.push(`${Number(t.staleRevoked)} ${t.staleRevoked === 1 ? "Schlüssel ist" : "Schlüssel sind"} hier widerrufen, in der Liste aber noch aktiv — Agenten nehmen ${t.staleRevoked === 1 ? "ihn" : "sie"} an, bis eine neue Liste hochgeladen ist.`);
    return `${facts}
      ${warn.map((w) => `<div class="callout callout-warn mt-3" role="status"><p class="m-0"><span aria-hidden="true">!</span> ${w}</p></div>`).join("")}`;
  }

  // Die Seite ohne das Recht Skripte ausführen (rmm.script.run, das verlangt die Schlüssel-API): ein Leerzustand mit Wort
  // statt einer Anfrage, die mit 403 endet (Nachbesserung Welle H, Befund 4). Der Eintrag in der Seitenleiste fehlt ohne das
  // Recht ohnehin (rmm-admin-ui.js); hierher kommt man nur über ein Lesezeichen oder einen Link.
  function noRightHtml() {
    return `<div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/konfiguration">RMM-Einstellungen</a></div>
        <h1>Signierschlüssel</h1>
        <p>Mit deinem Schlüssel (Windows Hello oder Sicherheitsschlüssel) unterschreibst du Skriptversionen und heikle Befehle.</p></div>
    </div>
    <div class="empty-state" id="sig-no-right" data-permission="rmm.script.run">
      <h2>Kein Zugriff</h2>
      <p>Signierschlüssel brauchen das Recht „Skripte ausführen“. Frag bei Bedarf einen Administrator.</p>
      <a class="btn btn-primary" href="#/rmm/konfiguration">Zu den RMM-Einstellungen</a>
    </div>`;
  }

  // Vor „erzwingen“: Skripte, deren neueste Version keine gültige Signatur hat (Bibliotheksskripte zuerst).
  function unsignedScriptsHtml(u) {
    if (!u || !u.count) return `<p class="mt-2 mb-0">${statusHtml("status-ok", "✓", "Alle Skripte haben eine gültig signierte neueste Version.")}</p>`;
    return `<div class="callout callout-warn mt-3" role="status"><p class="m-0"><span aria-hidden="true">!</span>
        ${Number(u.count)} ${u.count === 1 ? "Skript hat" : "Skripte haben"} keine gültig signierte neueste Version — in „erzwingen“ laufen sie nicht,
        auch nicht als Vorfall-Skript, Prüfskript oder Backup-/Virenschutz-Abfrage. Vorher signieren:</p>
      <ul class="mt-2 mb-0">${u.items.map((s) => `<li><a href="#/rmm/skripte/${Number(s.id)}">${esc(s.name)}</a> · Version ${Number(s.version)}${s.library ? " · aus der Bibliothek" : ""}</li>`).join("")}
        ${u.count > u.items.length ? `<li>… und ${Number(u.count - u.items.length)} weitere (RMM › Skripte)</li>` : ""}</ul></div>`;
  }

  // minMode (Review M3): signierter Mindestmodus der geltenden Vertrauensliste — gilt vor jeder Richtlinie.
  function modesHtml(modes, minMode = "off") {
    const warn = Number(modes && modes.warn) || 0;
    const enforce = Number(modes && modes.enforce) || 0;
    const floor = minMode === "warn" || minMode === "enforce"
      ? `<p class="mt-2 mb-0">${minModeHtml(minMode)} — Mindestmodus der offline signierten Vertrauensliste: schwächere Richtlinien wirken nicht.</p>`
      : "";
    if (!warn && !enforce) {
      return `<p class="m-0">${statusHtml("status-unknown", "–", "aus")} — keine Richtlinie verlangt Signaturen. Umschalten unter <a href="#/rmm/richtlinien">Richtlinien</a> › Sicherheit › „Signierte Befehle“.</p>${floor}`;
    }
    return `<p class="m-0">${warn ? statusHtml("status-warn", "!", `${warn} ${warn === 1 ? "Ebene" : "Ebenen"} „warnen“`) : ""}
      ${enforce ? statusHtml("status-ok", "✓", `${enforce} ${enforce === 1 ? "Ebene" : "Ebenen"} „erzwingen“`) : ""}
      · <a href="#/rmm/richtlinien">Richtlinien ansehen</a></p>${floor}`;
  }

  const api = {
    STATE, MODE_WORDS, statusHtml, deviceStateHtml, commandSignatureHtml, versionSignatureHtml, keyStateHtml,
    toB64url, fromB64url, signatureObject, requestOptions, creationOptions, decodeTrustlistFile, mergeResult,
    keysTableHtml, trustlistHtml, modesHtml, minModeHtml, unsignedScriptsHtml, noRightHtml,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuSigning = api;
})(typeof window !== "undefined" ? window : globalThis);

// ================================================================================================
// Im Browser: Signierfluss (window.dokuSign) und die Seite Signierschlüssel
// ================================================================================================
const SIGN_KIT = typeof window !== "undefined" ? window.dokuSigning : null;
const SIGN_ICON_KEY =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

function signCapable() {
  return typeof window.PublicKeyCredential === "function" && Boolean(navigator.credentials && navigator.credentials.get)
    && window.isSecureContext !== false;
}

async function signSha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

// Eine Nutzlast mit einem eigenen Schlüssel signieren (Windows Hello / Sicherheitsschlüssel fragt nach PIN
// oder Fingerabdruck). Wirft bei Abbruch (NotAllowedError) — der Aufrufer entscheidet, was dann passiert.
async function signPayload(signing) {
  if (!signCapable()) throw Object.assign(new Error("Dieser Browser kann nicht signieren (WebAuthn fehlt oder keine sichere Verbindung)."), { webauthn: true });
  const challenge = await signSha256(signing.payload);
  const cred = await navigator.credentials.get({ publicKey: SIGN_KIT.requestOptions(signing, challenge) });
  if (!cred) throw Object.assign(new Error("Keine Signatur erhalten."), { webauthn: true });
  return SIGN_KIT.signatureObject(new Uint8Array(cred.rawId), signing.payload, cred.response);
}

async function signCancelQuietly(commandId) {
  try {
    await api(`/api/commands/${encodeURIComponent(commandId)}/cancel`, { method: "POST" });
  } catch {
    // schon abgelaufen oder abgebrochen — nichts zu tun
  }
}

// Antwort „wartet auf Signatur“ (202) einer anlegenden Route zu Ende führen: signieren, Signatur senden,
// danach die Antwort zurückgeben, die die Route ohne Signatur geliefert hätte. Abbruch: erneut versuchen,
// in „warnen“ auf Wunsch ohne Signatur senden, sonst den Befehl verwerfen.
async function signComplete(data, { wait = 0 } = {}) {
  const s = data.signing;
  const label = `${s.label || s.type} auf ${s.hostname || "dem Gerät"}`;
  const post = (body) => api(`/api/commands/${encodeURIComponent(s.commandId)}/signature`, { method: "POST", body: JSON.stringify({ ...body, wait }) });
  for (let attempt = 1; ; attempt++) {
    let sig;
    try {
      sig = await signPayload(s);
    } catch (err) {
      const again = attempt < 3 && signCapable() && await stackDialog.confirm(
        `Die Signatur für „${label}“ wurde nicht erteilt (abgebrochen, Zeit abgelaufen oder kein passender Schlüssel).\n\nMit Windows Hello oder dem Sicherheitsschlüssel erneut signieren?`,
        { title: "Befehl signieren", confirmLabel: "Erneut signieren", cancelLabel: "Nicht signieren" });
      if (again) continue;
      if (s.mode === "warn" && await stackDialog.confirm(
        `„${label}“ ohne Signatur senden?\n\nDie Richtlinie steht auf „warnen“: das Gerät führt den Befehl aus und meldet die Signatur als fehlend. Das steht mit deinem Namen im Verlauf.`,
        { title: "Ohne Signatur senden", confirmLabel: "Ohne Signatur senden" })) {
        return SIGN_KIT.mergeResult(data.result, await post({ unsigned: true }));
      }
      await signCancelQuietly(s.commandId);
      throw new Error(err && err.webauthn ? `${err.message} Der Befehl wurde verworfen.` : "Nicht signiert — der Befehl wurde verworfen.");
    }
    try {
      return SIGN_KIT.mergeResult(data.result, await post({ signature: sig }));
    } catch (err) {
      // Vom Server abgelehnt (400 mit Klasse): nicht still weiter — Befehl verwerfen, Grund zeigen.
      if (err && err.status === 400) await signCancelQuietly(s.commandId);
      throw err;
    }
  }
}

// Skriptversion signieren (direkt nach dem Veröffentlichen oder über den Knopf „Signieren“).
async function signVersion(scriptId, version, signing = null) {
  const s = signing || await api(`/api/rmm/scripts/${encodeURIComponent(scriptId)}/versions/${encodeURIComponent(version)}/signing`);
  const sig = await signPayload(s);
  return api(`/api/rmm/scripts/${encodeURIComponent(scriptId)}/versions/${encodeURIComponent(version)}/signature`, {
    method: "POST", body: JSON.stringify({ signature: sig }),
  });
}

if (typeof window !== "undefined") window.dokuSign = { capable: signCapable, complete: signComplete, signPayload, signVersion };

// --- Seite #/rmm/signierschluessel -------------------------------------------------------------------

async function renderSigningKeys() {
  // Die Schlüssel-API verlangt rmm.script.run (signing-routes.js). Ohne das Recht gar nicht erst fragen: kein 403 in Konsole
  // und Netzwerk, kein ungefangener Fehler, statt der allgemeinen „Kein Zugriff"-Seite ein Leerzustand, der sagt, was fehlt.
  if (!can("rmm.script.run")) {
    setHeaderPath(["RMM", "#/rmm"], ["RMM-Einstellungen", "#/rmm/konfiguration"], "Signierschlüssel");
    view.innerHTML = SIGN_KIT.noRightHtml();
    return;
  }
  view.innerHTML = loadingHtml("Lädt Signierschlüssel …");
  const data = await api("/api/rmm/signing-keys");
  setHeaderPath(["RMM", "#/rmm"], ["RMM-Einstellungen", "#/rmm/konfiguration"], "Signierschlüssel");
  const fmt = (d) => window.stackFormat.dateTime(d);
  const capable = signCapable();
  const mine = data.keys.filter((k) => k.own);
  const others = data.keys.filter((k) => !k.own);
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/konfiguration">RMM-Einstellungen</a></div>
        <h1>Signierschlüssel</h1>
        <p>Mit deinem Schlüssel (Windows Hello oder Sicherheitsschlüssel) unterschreibst du Skriptversionen und heikle Befehle.
          Ein Agent ab 2.8 führt in „erzwingen“ nur aus, was ein Schlüssel aus der offline signierten Vertrauensliste unterschrieben hat —
          ein übernommener Server oder eine gestohlene Sitzung reicht dafür nicht.</p></div>
      ${capable ? `<div class="view-header-actions"><button type="button" class="btn btn-primary" id="sig-add">${SIGN_ICON_KEY} Schlüssel anlegen</button></div>` : ""}
    </div>
    ${capable ? "" : `<div class="callout callout-warn" role="status"><p class="m-0"><span aria-hidden="true">!</span>
      Dieser Browser kann nicht signieren (WebAuthn fehlt oder die Seite läuft nicht über HTTPS). Schlüssel anlegen und signieren geht nur in einem aktuellen Edge, Chrome oder Firefox.</p></div>`}
    <section class="card" id="sig-mine">
      <div class="card-head"><h2>Meine Schlüssel</h2><span class="card-meta">${Number(data.usable)} ${data.usable === 1 ? "kann" : "können"} jetzt signieren</span></div>
      ${SIGN_KIT.keysTableHtml(mine, { user: data.user, fmt })}
    </section>
    ${data.admin ? `<section class="mt-4 card" id="sig-all">
      <div class="card-head"><h2>Alle Schlüssel</h2><span class="card-meta">nur für Admins</span></div>
      ${others.length ? SIGN_KIT.keysTableHtml(others, { admin: true, user: data.user, fmt }) : `<p class="m-0 muted">Andere Benutzer haben noch keine Schlüssel.</p>`}
    </section>` : ""}
    <section class="mt-4 card">
      <div class="card-head"><h2>Modus</h2></div>
      ${SIGN_KIT.modesHtml(data.modes, data.minMode)}
      <p class="mt-2 mb-0 text-sm muted">„warnen“: ausführen und melden. „erzwingen“: nur signiert — braucht mindestens zwei aktive Schlüssel in der Vertrauensliste
        (jetzt ${Number(data.enforceKeys)}). Agenten vor 2.8 bekommen in „erzwingen“ keine signaturpflichtigen Befehle.</p>
      ${SIGN_KIT.unsignedScriptsHtml(data.unsignedScripts)}
    </section>
    ${data.admin ? `<section class="mt-4 card" id="sig-trustlist">
      <div class="card-head"><h2>Vertrauensliste</h2><span class="card-meta">nur für Admins</span></div>
      ${SIGN_KIT.trustlistHtml(data.trustlist, { fmt })}
      <ol class="mt-3 mb-0 stack stack-sm text-sm measure">
        <li><div class="field mb-2"><label for="sig-min-mode">Mindestmodus für alle Agenten (wird mitsigniert)</label>
            <select id="sig-min-mode">
              ${["off", "warn", "enforce"].map((m) => `<option value="${m}" ${(data.minMode || "off") === m ? "selected" : ""}>${
                { off: "aus — die Richtlinie entscheidet", warn: "warnen — mindestens melden", enforce: "erzwingen — nur Signiertes (mindestens zwei aktive Schlüssel)" }[m]}</option>`).join("")}
            </select>
            <p class="hint">Agenten ab 2.8 prüfen mindestens so streng, egal was die Richtlinie sagt — ein übernommener Server kann das nicht senken.
              Senken geht nur mit einer neu signierten Liste.</p></div>
          <button type="button" class="btn btn-ghost btn-sm" id="sig-export">Vertrauensliste exportieren</button>
          — enthält alle registrierten Schlüssel, widerrufene mit Zeitpunkt, und den Mindestmodus.</li>
        <li>Auf deinem Arbeitsplatz signieren (derselbe Schlüssel wie für Agent-Releases, Anleitung im
          <a href="${window.stack.url("know")}/handbuch/ueberwachen-und-alarmieren">Handbuch</a>) — prüfe die angezeigten Benutzer und Namen, bevor du bestätigst.</li>
        <li><button type="button" class="btn btn-ghost btn-sm" id="sig-upload">Signierte Liste hochladen …</button>
          <input type="file" id="sig-upload-file" accept=".json,application/json" hidden> — die Datei <code>trustlist.signed.json</code>.
          Agenten holen sie mit dem nächsten Heartbeat.</li>
      </ol>
    </section>` : ""}`;
  view.querySelector("#sig-add")?.addEventListener("click", (e) => signAddKey(e.currentTarget));
  view.querySelectorAll("[data-revoke]").forEach((btn) => btn.addEventListener("click", () => signRevokeKey(btn)));
  view.querySelector("#sig-export")?.addEventListener("click", (e) => signExportTrustlist(e.currentTarget, view.querySelector("#sig-min-mode").value));
  const upload = view.querySelector("#sig-upload");
  const file = view.querySelector("#sig-upload-file");
  upload?.addEventListener("click", () => file.click());
  file?.addEventListener("change", () => signUploadTrustlist(file));
}

async function signAddKey(btn) {
  btn.disabled = true;
  try {
    // Optionen zuerst holen: danach folgt das Erzeugen direkt auf den Klick im Namensdialog (Safari verlangt das).
    const { publicKey } = await api("/api/rmm/signing-keys/registration", { method: "POST", body: "{}" });
    const name = await stackDialog.prompt("Name für diesen Schlüssel — woran erkennst du ihn wieder?", {
      title: "Schlüssel anlegen", value: "Arbeitsplatz – Windows Hello", confirmLabel: "Weiter zu Windows Hello",
    });
    if (!name) return;
    const cred = await navigator.credentials.create({ publicKey: SIGN_KIT.creationOptions(publicKey) });
    if (!cred) throw new Error("Kein Schlüssel erzeugt.");
    await api("/api/rmm/signing-keys", {
      method: "POST",
      body: JSON.stringify({
        name: name.trim(), rawId: SIGN_KIT.toB64url(cred.rawId),
        clientDataJSON: SIGN_KIT.toB64url(cred.response.clientDataJSON), attestationObject: SIGN_KIT.toB64url(cred.response.attestationObject),
      }),
    });
    stackDialog.notice("Schlüssel angelegt. Signieren kann er, sobald ein Admin die Vertrauensliste neu signiert und hochgeladen hat.");
    await renderSigningKeys();
  } catch (err) {
    stackDialog.error(err && err.name === "NotAllowedError" ? "Abgebrochen — es wurde kein Schlüssel angelegt." : (err.message || "Schlüssel konnte nicht angelegt werden."));
  } finally {
    btn.disabled = false;
  }
}

async function signRevokeKey(btn) {
  const name = btn.dataset.name;
  if (!await stackDialog.confirm(
    `Schlüssel „${name}“ widerrufen?\n\nIm Server gilt er sofort nicht mehr; Agenten erfahren es mit der nächsten signierten Vertrauensliste — danach exportieren, signieren und hochladen. Ein Widerruf lässt sich nicht zurücknehmen.`,
    { title: "Schlüssel widerrufen", confirmLabel: "Widerrufen", danger: true })) return;
  btn.disabled = true;
  try {
    await api(`/api/rmm/signing-keys/${encodeURIComponent(btn.dataset.revoke)}/revoke`, { method: "POST", body: "{}" });
    await renderSigningKeys();
  } catch (err) {
    btn.disabled = false;
    stackDialog.error(err.message || "Widerrufen fehlgeschlagen.");
  }
}

// Export mit Mindestmodus (Review M3): über api(), damit eine Ablehnung (z. B. „erzwingen“ mit nur einem
// Schlüssel) als Meldung kommt statt als heruntergeladene Fehlerdatei.
async function signExportTrustlist(btn, minMode) {
  btn.disabled = true;
  try {
    const list = await api(`/api/rmm/signing-keys/trustlist.json?minMode=${encodeURIComponent(minMode || "off")}`);
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(list, null, 2)}\n`], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "trustlist.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    stackDialog.error(err.message || "Export fehlgeschlagen.");
  } finally {
    btn.disabled = false;
  }
}

async function signUploadTrustlist(input) {
  const f = input.files && input.files[0];
  input.value = "";
  if (!f) return;
  let signed;
  try {
    signed = JSON.parse(SIGN_KIT.decodeTrustlistFile(await f.arrayBuffer()));
  } catch {
    stackDialog.error("Die Datei ist kein JSON — bitte trustlist.signed.json aus dem Signierskript wählen.");
    return;
  }
  try {
    const r = await api("/api/rmm/signing-keys/trustlist", { method: "POST", body: JSON.stringify({ signed }) });
    stackDialog.notice(r.unchanged ? "Diese Liste gilt schon."
      : `Vertrauensliste übernommen: ${r.active} aktive von ${r.total} Schlüsseln, Mindestmodus „${SIGN_KIT.MODE_WORDS[r.minMode] || "aus"}“.`);
    await renderSigningKeys();
  } catch (err) {
    stackDialog.error(err.message || "Hochladen fehlgeschlagen.");
  }
}
