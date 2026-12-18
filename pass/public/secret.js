// Einmal-Geheimnis-Link — Erstellung/Verwaltung. Die Verschlüsselung passiert hier im Browser
// (lib/crypto-envelope.js); der Server bekommt nur Chiffrat+IV, nie den Klartext und nie den
// Schlüssel. Der volle Link (mit Schlüssel im #-Fragment) wird nirgendwo gespeichert — er wird
// nur direkt nach dem Erzeugen einmal angezeigt.
let secretText = "";
let secretLabel = "";
let secretTtl = "1d";
let secretMaxReadsMode = "1";
let secretMaxReadsN = 5;
let secretPassphrase = "";
let secretLastResult = null;
let secretListFilter = "";
// Übergabe aus Dokumentation/Service Desk (TX-04, shared/handover.js): { phase: "waiting"|"received"|"ended",
// fromName, name?, multiline?, shown?, kind?, reason? } – nur Zustand der Anzeige; der Wert selbst steht wie jede
// Eingabe nur in secretText (Speicher dieser Seite), nie in Adresse, Web-Storage oder Log.
let secretHandover = null;
// Muss zu MAX_READS_CAP in lib/secrets.js passen — der Server ist die eigentliche Grenze, das
// hier ist nur die Eingabebeschränkung im Formular.
const PASS_MAX_READS_CAP = 20;
// Muss zu LABEL_MAX in lib/secrets.js passen.
const PASS_LABEL_MAX = 120;

const TTL_LABELS = { "1h": "1 Stunde", "1d": "1 Tag", "7d": "7 Tage" };
// Re-Audit R4, Paket pass-1: Statuswort statt Farbe (Bauregel 21) UND wiederauffindbar über die
// Bezeichnung statt einer Liste von IDs. Reihenfolge wie lib/secrets.js#statusOf.
const STATUS_LABELS = { aktiv: "Aktiv", abgerufen: "Abgerufen", abgelaufen: "Abgelaufen", widerrufen: "Widerrufen", zerstoert: "Zerstört" };

async function secretsApi(path, opts) {
  let res;
  try {
    res = await fetch(path, { ...opts, headers: opts && opts.body ? { "Content-Type": "application/json" } : undefined });
  } catch (e) {
    throw new Error(friendlyFetchError(e));
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

function renderSecret() {
  const panel = document.getElementById("tool-panel");
  panel.innerHTML = `
    <div class="card">
      <h2>Einmal-Geheimnis-Link</h2>
      <p class="muted">Verschlüsselt hier im Browser, bevor irgendetwas den Server erreicht. Der Schlüssel steht nur im Link selbst (nach dem #) — nicht auf dem Server, nicht in dieser Liste.</p>
      <div id="secret-create" class="stack stack-sm"></div>
      <div id="secret-result"></div>
      <div class="cluster" style="justify-content:space-between; align-items:baseline;">
        <h2>Meine Links</h2>
        <div class="field" style="margin:0;">
          <label for="secret-list-filter" class="sr-only">Nach Status filtern</label>
          <select id="secret-list-filter">
            <option value="">Alle</option>
            ${Object.entries(STATUS_LABELS).map(([id, label]) => `<option value="${id}" ${secretListFilter === id ? "selected" : ""}>${label}</option>`).join("")}
          </select>
        </div>
      </div>
      <div id="secret-list">${stackText.loadingHtml()}</div>
    </div>`;
  document.getElementById("secret-list-filter").addEventListener("change", (ev) => {
    secretListFilter = ev.target.value;
    loadSecretList();
  });
  renderSecretForm();
  loadSecretList();
}

function renderSecretForm() {
  const wrap = document.getElementById("secret-create");
  // Übernommener Wert (TX-04): verdeckt wie jedes Passwortfeld. Einzeilig als Passwortfeld mit Auge; mehrzeilig
  // (ein Passwortfeld verlöre die Zeilenumbrüche) erst nach „Anzeigen“ im normalen Textfeld.
  const handed = !!secretHandover && secretHandover.phase === "received";
  const maskedMulti = handed && secretHandover.multiline && !secretHandover.shown;
  const textField = !handed
    ? `<textarea id="secret-text" rows="3" class="mono">${escapeHtml(secretText)}</textarea>`
    : maskedMulti
      ? `<div class="cluster"><span class="mono" id="secret-text-masked">••••••••</span><span class="muted">mehrzeilig, verdeckt</span><button type="button" class="btn btn-ghost btn-sm" id="secret-text-show">Anzeigen</button></div>`
      : secretHandover.multiline
        ? `<textarea id="secret-text" rows="3" class="mono"></textarea>`
        : `<div class="input-with-actions">
            <input id="secret-text" type="password" class="mono" autocomplete="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other">
            <button type="button" class="btn-icon" id="secret-text-reveal" title="Anzeigen" aria-label="Passwort anzeigen">${EYE_ICON}</button>
          </div>`;
  wrap.innerHTML = `
    <div class="callout" id="secret-handover" role="status" hidden></div>
    <div class="tool-input">
      <div class="field">
        <label for="secret-label">Bezeichnung <span aria-hidden="true">*</span></label>
        <input id="secret-label" type="text" maxlength="${PASS_LABEL_MAX}" placeholder="z.B. WLAN-Passwort Musterbau GmbH" value="${escapeHtml(secretLabel)}">
        <p class="hint">Damit findest du den Link später in „Meine Links" wieder — steht nicht im Link selbst und geht nicht an den Empfänger.</p>
      </div>
      <div class="field">
        <label${maskedMulti ? "" : ' for="secret-text"'}>Text / Passwort</label>
        ${textField}
      </div>
      <button type="button" class="btn btn-primary" id="secret-create-btn" data-perm="pass.anlegen">Link erzeugen</button>
    </div>
    <details class="fold">
      <summary>Erweitert</summary>
      <div class="fold-body">
        <div class="field-row">
          <div class="field">
            <label for="secret-ttl">Gültig für</label>
            <select id="secret-ttl">${Object.entries(TTL_LABELS).map(([id, label]) => `<option value="${id}" ${secretTtl === id ? "selected" : ""}>${label}</option>`).join("")}</select>
          </div>
          <div class="field">
            <label for="secret-reads-mode">Lesbar</label>
            <select id="secret-reads-mode">
              <option value="1" ${secretMaxReadsMode === "1" ? "selected" : ""}>Einmal</option>
              <option value="n" ${secretMaxReadsMode === "n" ? "selected" : ""}>Mehrfach</option>
            </select>
          </div>
        </div>
        ${secretMaxReadsMode === "n" ? `<div class="field"><label for="secret-reads-n">Anzahl (max. ${PASS_MAX_READS_CAP})</label><input id="secret-reads-n" type="number" min="2" max="${PASS_MAX_READS_CAP}" value="${secretMaxReadsN}"></div>` : ""}
        <div class="field">
          <label for="secret-passphrase">Zusätzliche Passphrase (optional)</label>
          <div class="input-with-actions">
            <input id="secret-passphrase" type="password" autocomplete="off" value="${escapeHtml(secretPassphrase)}">
            <button type="button" class="btn-icon" id="secret-pw-reveal" title="Anzeigen" aria-label="Passphrase anzeigen">${EYE_ICON}</button>
          </div>
          <p class="hint">Wird dem Empfänger auf einem anderen Weg mitgeteilt (Telefon, separate Nachricht) — steht nirgendwo neben dem Link.</p>
        </div>
      </div>
    </details>`;

  document.getElementById("secret-label").addEventListener("input", (ev) => (secretLabel = ev.target.value));
  const textEl = document.getElementById("secret-text");
  if (textEl) {
    if (handed) textEl.value = secretText; // als Eigenschaft, nicht ins Markup geschrieben
    textEl.addEventListener("input", (ev) => (secretText = ev.target.value));
  }
  const textReveal = document.getElementById("secret-text-reveal");
  if (textReveal && textEl) stackReveal(textReveal, textEl);
  const textShow = document.getElementById("secret-text-show");
  if (textShow) {
    textShow.addEventListener("click", () => {
      secretHandover.shown = true;
      renderSecretForm();
      document.getElementById("secret-text")?.focus();
    });
  }
  renderHandoverNotice();
  document.getElementById("secret-ttl").addEventListener("change", (ev) => (secretTtl = ev.target.value));
  document.getElementById("secret-reads-mode").addEventListener("change", (ev) => {
    secretMaxReadsMode = ev.target.value;
    renderSecretForm();
  });
  const readsN = document.getElementById("secret-reads-n");
  if (readsN) readsN.addEventListener("input", (ev) => (secretMaxReadsN = Number(ev.target.value)));
  const pwInput = document.getElementById("secret-passphrase");
  pwInput.addEventListener("input", (ev) => (secretPassphrase = ev.target.value));
  stackReveal(document.getElementById("secret-pw-reveal"), pwInput);
  document.getElementById("secret-create-btn").addEventListener("click", createSecretLink);
}

async function createSecretLink() {
  // Meldungen über stackDialog.fieldError (role=alert, aria-invalid, Fokus am Feld); der Bereich ist das
  // Eingabeblock samt Knopf, damit eine Serverfehlermeldung direkt unter dem Knopf steht.
  const scope = document.querySelector("#secret-create .tool-input");
  stackDialog.clearFieldError(scope);
  // Eigener, ablehnender Schritt vor dem Absenden (Bauregel 16) — dieselbe Regel wie server.js,
  // hier nur, damit der Fehler ohne Umweg über den Server erscheint.
  if (!secretLabel.trim()) {
    stackDialog.fieldError(scope, "Bitte eine Bezeichnung eingeben.", "secret-label");
    return;
  }
  if (secretLabel.trim().length > PASS_LABEL_MAX) {
    stackDialog.fieldError(scope, `Bezeichnung ist zu lang (höchstens ${PASS_LABEL_MAX} Zeichen).`, "secret-label");
    return;
  }
  if (!secretText.trim()) {
    stackDialog.fieldError(scope, "Bitte einen Text eingeben.", "secret-text");
    return;
  }
  const btn = document.getElementById("secret-create-btn");
  btn.disabled = true;
  btn.textContent = "Wird erzeugt …";
  try {
    const { keyB64, ciphertextB64, ivB64 } = await PassCrypto.encryptText(secretText);
    const maxReads = secretMaxReadsMode === "n" ? secretMaxReadsN : 1;
    const result = await secretsApi("/api/secrets", {
      method: "POST",
      body: JSON.stringify({ ciphertext: ciphertextB64, iv: ivB64, ttl: secretTtl, maxReads, passphrase: secretPassphrase || undefined, label: secretLabel.trim() }),
    });
    secretLastResult = { ...result, fullUrl: `${result.url}#${keyB64}` };
    secretText = "";
    secretLabel = "";
    secretPassphrase = "";
    secretHandover = null;
    renderSecretForm();
    renderSecretResult();
    loadSecretList();
  } catch (e) {
    stackDialog.fieldError(scope, e.message || "Der Link konnte nicht erzeugt werden. Bitte noch einmal versuchen.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Link erzeugen";
  }
}

function renderSecretResult() {
  const wrap = document.getElementById("secret-result");
  if (!secretLastResult) {
    wrap.innerHTML = "";
    return;
  }
  const r = secretLastResult;
  wrap.innerHTML = `
    <div class="secret-result-card tool-result">
      <div class="tool-result-head">
        <h2>Link erzeugt</h2>
        <div class="tool-result-actions">
          <button type="button" class="btn-icon" id="secret-link-copy" title="Kopieren" aria-label="Link kopieren">${COPY_ICON}</button>
          <button type="button" class="btn-icon" id="secret-link-qr" title="Als QR-Code anzeigen" aria-label="Als QR-Code anzeigen">${QR_ICON}</button>
        </div>
      </div>
      <p class="checker-label"><strong>Nur jetzt sichtbar</strong>, wird nirgendwo gespeichert:</p>
      <div class="tool-result-body">
        <input type="text" id="secret-link-value" class="mono" readonly value="${escapeHtml(r.fullUrl)}">
      </div>
      <p class="muted">Gültig bis ${new Date(r.expiresAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })} Uhr (deutsche Zeit) · ${r.maxReads === 1 ? "einmal lesbar" : `bis zu ${r.maxReads}× lesbar`}${r.hasPassphrase ? " · mit Passphrase" : ""}</p>
    </div>`;
  document.getElementById("secret-link-copy").addEventListener("click", (ev) => copyToClipboard(ev.currentTarget, r.fullUrl, "Link kopiert"));
  document.getElementById("secret-link-qr").addEventListener("click", () => showQrModal(r.fullUrl));
}

// Statuswort je Zeile — nie nur per Farbe erkennbar (Bauregel 21). `status` kommt fertig vom
// Server (lib/secrets.js#statusOf, dieselbe Rangfolge wie STATUS_LABELS oben); Widerrufen und
// zerstört tragen zusätzlich wann/wer, wo vorhanden.
function secretStatusText(it) {
  const word = STATUS_LABELS[it.status] || it.status;
  if (it.status === "abgerufen") return `${word} am ${new Date(it.consumedAt).toLocaleString("de-DE")}`;
  if (it.status === "zerstoert") return `${word} (zu viele falsche Passphrasen)`;
  if (it.status === "widerrufen") return `${word}${it.revokedAt ? ` am ${new Date(it.revokedAt).toLocaleString("de-DE")}` : ""}${it.revokedBy ? ` von ${escapeHtml(it.revokedBy)}` : ""}`;
  return word;
}

async function loadSecretList() {
  const listEl = document.getElementById("secret-list");
  try {
    const qs = secretListFilter ? `?status=${encodeURIComponent(secretListFilter)}` : "";
    const { items } = await secretsApi(`/api/secrets${qs}`);
    if (!listEl) return;
    if (items.length === 0) {
      listEl.innerHTML = `<p class="empty-state">${secretListFilter ? "Keine Links mit diesem Status." : "Noch keine Links erzeugt."}</p>`;
      return;
    }
    listEl.innerHTML = `<ul class="history-list">${items
      .map(
        (it) => `
      <li class="history-row" data-id="${it.id}">
        <span class="history-meta muted"><strong>${escapeHtml(it.label || "(ohne Bezeichnung)")}</strong> · ${new Date(it.createdAt).toLocaleString("de-DE")} · gültig bis ${new Date(it.expiresAt).toLocaleString("de-DE")} · ${it.readCount}/${it.maxReads} gelesen${it.hasPassphrase ? " · Passphrase" : ""}${it.createdBy ? " · " + escapeHtml(it.createdBy) : ""} · ${secretStatusText(it)}</span>
        ${it.status === "aktiv" ? `<button type="button" class="btn btn-ghost secret-revoke-btn" data-perm="pass.loeschen" data-id="${it.id}">Widerrufen</button>` : ""}
      </li>`
      )
      .join("")}</ul>`;
    listEl.querySelectorAll(".secret-revoke-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const confirmed = await stackDialog.confirm(
          "Diesen Link wirklich widerrufen? Er kann danach nicht mehr abgerufen werden.",
          { title: "Link widerrufen", confirmLabel: "Widerrufen" }
        );
        if (!confirmed) return;
        btn.disabled = true;
        try {
          await secretsApi(`/api/secrets/${btn.dataset.id}`, { method: "DELETE" });
          loadSecretList();
        } catch (e) {
          btn.disabled = false;
          stackDialog.error(e.message || "Widerrufen fehlgeschlagen.");
        }
      });
    });
  } catch (e) {
    if (listEl) listEl.innerHTML = `<p class="empty-state">Verlauf konnte nicht geladen werden.</p>`;
  }
}

// --- Übergabe aus Dokumentation/Service Desk (TX-04) ---------------------------------------------------------
// shared/handover.js prüft Ursprung, Quelle, Nonce, Form und Länge und nimmt genau EINE Nachricht an. Hier nur die
// Anzeige: Hinweis über dem Formular (Name als Text, nie als HTML), „Verwerfen“ löscht den Wert sofort. Ein Link
// entsteht nur über „Link erzeugen“.
const HANDOVER_END_TEXT = {
  "refused:no-permission": "Dir fehlt das Recht, Einmal-Links zu erzeugen. Es wurde nichts übernommen.",
  "refused:unavailable": "Deine Rechte ließen sich gerade nicht prüfen. Es wurde nichts übernommen – bitte die Übergabe noch einmal starten.",
  "aborted:reveal-failed": "Das Passwort konnte dort nicht abgerufen werden. Es wurde nichts übernommen; der Grund steht im anderen Fenster.",
  "aborted:empty": "Bei diesem Zugang ist kein Passwort hinterlegt. Es wurde nichts übernommen.",
  "aborted:too-long": "Der Wert ist zu lang für einen Einmal-Link. Es wurde nichts übernommen.",
  "aborted:timeout": "Die Übergabe hat zu lange gedauert. Es wurde nichts übernommen – bitte noch einmal „Per Einmal-Link teilen“ wählen.",
  timeout: "Die Übergabe kam nicht an. Es wurde nichts übernommen – bitte noch einmal „Per Einmal-Link teilen“ wählen.",
  "no-opener": "Diese Seite wurde nicht aus dem Fenster mit dem Zugang geöffnet. Es gibt nichts zu übernehmen – bitte dort „Per Einmal-Link teilen“ wählen.",
};

function renderHandoverNotice() {
  const box = document.getElementById("secret-handover");
  if (!box) return;
  const h = secretHandover;
  box.replaceChildren();
  box.className = "callout";
  if (!h) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const line = document.createElement("p");
  line.className = "m-0";
  if (h.phase === "waiting") {
    line.textContent = `Übernahme aus ${h.fromName} läuft …`;
    box.append(line);
    return;
  }
  const row = document.createElement("div");
  row.className = "cluster justify-between";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-ghost btn-sm";
  if (h.phase === "received") {
    const strong = document.createElement("strong");
    strong.textContent = h.name || "(ohne Namen)";
    line.append(`Übernommen aus ${h.fromName}: `, strong);
    const hint = document.createElement("p");
    hint.className = "hint m-0";
    hint.textContent = "Prüfe Gültigkeit und Abrufzahl, dann „Link erzeugen“. Verwerfen löscht den Wert aus dieser Seite.";
    const text = document.createElement("div");
    text.append(line, hint);
    btn.id = "secret-handover-discard";
    btn.textContent = "Verwerfen";
    btn.addEventListener("click", discardHandover);
    row.append(text, btn);
    box.append(row);
    return;
  }
  box.classList.add("callout-warn");
  const key = h.reason ? `${h.kind}:${h.reason}` : h.kind;
  line.textContent = `Nicht übernommen aus ${h.fromName}: ${HANDOVER_END_TEXT[key] || HANDOVER_END_TEXT.timeout}`;
  btn.id = "secret-handover-dismiss";
  btn.textContent = "Ausblenden";
  btn.addEventListener("click", () => {
    secretHandover = null;
    renderHandoverNotice();
  });
  row.append(line, btn);
  box.append(row);
}

function discardHandover() {
  secretText = "";
  secretLabel = "";
  secretHandover = null;
  renderSecretForm();
  document.getElementById("secret-label")?.focus();
  stackDialog.notice("Übernommenen Wert verworfen.");
}

function refreshHandoverView() {
  if (document.getElementById("secret-create")) renderSecretForm();
}

if (window.stackHandover) {
  window.stackHandover.receive({
    // Recht „Einmal-Links anlegen“ wie der Server (POST /api/secrets); ohne Auskunft: nicht übernehmen.
    checkPermission: async () => {
      try {
        const res = await fetch("/api/me");
        if (!res.ok) return "unavailable";
        const me = await res.json();
        return Array.isArray(me.permissions) && me.permissions.includes("pass.anlegen") ? true : "no-permission";
      } catch {
        return "unavailable";
      }
    },
    onWaiting: (fromName) => {
      secretHandover = { phase: "waiting", fromName };
      refreshHandoverView();
    },
    onSecret: ({ value, label, fromName }) => {
      secretText = value;
      secretLabel = label.slice(0, PASS_LABEL_MAX);
      secretLastResult = null;
      secretHandover = { phase: "received", fromName, name: label, multiline: /[\r\n]/.test(value), shown: false };
      refreshHandoverView();
      renderSecretResultIfShown();
    },
    onEnd: (kind, reason, fromName) => {
      secretHandover = { phase: "ended", fromName, kind, reason };
      refreshHandoverView();
    },
  });
}

function renderSecretResultIfShown() {
  if (document.getElementById("secret-result")) renderSecretResult();
}

// Rechte (shared/perms-ui.js, Rechte-Katalog 2026-09-26): deaktiviert „Link erzeugen“ und
// „Widerrufen“ ohne Recht, auch nachdem die Liste neu gerendert wurde. Der Server prüft ohnehin.
fetch("/api/me")
  .then((r) => (r.ok ? r.json() : null))
  .then((me) => me && window.stackPerms && window.stackPerms.init(me))
  .catch(() => {});
