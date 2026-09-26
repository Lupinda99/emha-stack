// Einmal-Geheimnis-Link — Erstellung/Verwaltung. Die Verschlüsselung passiert hier im Browser
// (lib/crypto-envelope.js); der Server bekommt nur Chiffrat+IV, nie den Klartext und nie den
// Schlüssel. Der volle Link (mit Schlüssel im #-Fragment) wird nirgendwo gespeichert — er wird
// nur direkt nach dem Erzeugen einmal angezeigt.
let secretText = "";
let secretTtl = "1d";
let secretMaxReadsMode = "1";
let secretMaxReadsN = 5;
let secretPassphrase = "";
let secretLastResult = null;
// Muss zu MAX_READS_CAP in lib/secrets.js passen — der Server ist die eigentliche Grenze, das
// hier ist nur die Eingabebeschränkung im Formular.
const PASS_MAX_READS_CAP = 20;

const TTL_LABELS = { "1h": "1 Stunde", "1d": "1 Tag", "7d": "7 Tage" };

function secretsApi(path, opts) {
  return fetch(path, { ...opts, headers: opts && opts.body ? { "Content-Type": "application/json" } : undefined }).then(async (res) => {
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
    return data;
  });
}

function renderSecret() {
  const panel = document.getElementById("tool-panel");
  panel.innerHTML = `
    <div class="card">
      <h2>Einmal-Geheimnis-Link</h2>
      <p class="muted">Verschlüsselt hier im Browser, bevor irgendetwas den Server erreicht. Der Schlüssel steht nur im Link selbst (nach dem #) — nicht auf dem Server, nicht in dieser Liste.</p>
      <div id="secret-create"></div>
      <div id="secret-result"></div>
      <h2>Meine aktiven Links</h2>
      <div id="secret-list"><p class="muted">Lädt …</p></div>
    </div>`;
  renderSecretForm();
  loadSecretList();
}

function renderSecretForm() {
  const wrap = document.getElementById("secret-create");
  wrap.innerHTML = `
    <div class="field">
      <label for="secret-text">Text / Passwort</label>
      <textarea id="secret-text" rows="3" class="mono">${escapeHtml(secretText)}</textarea>
    </div>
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
        <button type="button" class="btn-icon" id="secret-pw-reveal" title="Anzeigen">${EYE_ICON}</button>
      </div>
      <p class="hint">Wird dem Empfänger auf einem anderen Weg mitgeteilt (Telefon, separate Nachricht) — steht nirgendwo neben dem Link.</p>
    </div>
    <p class="field-error" id="secret-error"></p>
    <button type="button" class="btn btn-primary" id="secret-create-btn" data-perm="pass.anlegen">Link erzeugen</button>`;

  document.getElementById("secret-text").addEventListener("input", (ev) => (secretText = ev.target.value));
  document.getElementById("secret-ttl").addEventListener("change", (ev) => (secretTtl = ev.target.value));
  document.getElementById("secret-reads-mode").addEventListener("change", (ev) => {
    secretMaxReadsMode = ev.target.value;
    renderSecretForm();
  });
  const readsN = document.getElementById("secret-reads-n");
  if (readsN) readsN.addEventListener("input", (ev) => (secretMaxReadsN = Number(ev.target.value)));
  const pwInput = document.getElementById("secret-passphrase");
  pwInput.addEventListener("input", (ev) => (secretPassphrase = ev.target.value));
  document.getElementById("secret-pw-reveal").addEventListener("click", () => {
    const showing = pwInput.type === "text";
    pwInput.type = showing ? "password" : "text";
  });
  document.getElementById("secret-create-btn").addEventListener("click", createSecretLink);
}

async function createSecretLink() {
  const errorEl = document.getElementById("secret-error");
  errorEl.textContent = "";
  if (!secretText.trim()) {
    errorEl.textContent = "Bitte einen Text eingeben.";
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
      body: JSON.stringify({ ciphertext: ciphertextB64, iv: ivB64, ttl: secretTtl, maxReads, passphrase: secretPassphrase || undefined }),
    });
    secretLastResult = { ...result, fullUrl: `${result.url}#${keyB64}` };
    secretText = "";
    secretPassphrase = "";
    renderSecretForm();
    renderSecretResult();
    loadSecretList();
  } catch (e) {
    errorEl.textContent = e.message || "Fehler beim Erzeugen.";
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
    <div class="secret-result-card">
      <p class="checker-label">Link erzeugt — <strong>nur jetzt sichtbar</strong>, wird nirgendwo gespeichert:</p>
      <div class="input-with-actions">
        <input type="text" id="secret-link-value" class="mono" readonly value="${escapeHtml(r.fullUrl)}">
        <button type="button" class="btn-icon" id="secret-link-copy" title="Kopieren">${COPY_ICON}</button>
        <button type="button" class="btn-icon" id="secret-link-qr" title="Als QR-Code anzeigen">${QR_ICON}</button>
      </div>
      <p class="muted">Gültig bis ${new Date(r.expiresAt).toLocaleString("de-DE")} · ${r.maxReads === 1 ? "einmal lesbar" : `bis zu ${r.maxReads}× lesbar`}${r.hasPassphrase ? " · mit Passphrase" : ""}</p>
    </div>`;
  document.getElementById("secret-link-copy").addEventListener("click", (ev) => copyToClipboard(ev.currentTarget, r.fullUrl));
  document.getElementById("secret-link-qr").addEventListener("click", () => showQrModal(r.fullUrl));
}

// Statuswort je Zeile — nie nur per Farbe erkennbar (Bauregel 21). Ein bereits abgerufener oder
// zerstoerter Link hat kein Chiffrat mehr; "Widerrufen" bleibt daher nur bei aktiven Links.
function secretStatusText(it) {
  if (!it.consumedAt) return "";
  if (it.destroyedReason === "passphrase_attempts") return " · zerstört (zu viele falsche Passphrasen)";
  return ` · abgerufen am ${new Date(it.consumedAt).toLocaleString("de-DE")}`;
}

async function loadSecretList() {
  const listEl = document.getElementById("secret-list");
  try {
    const { items } = await secretsApi("/api/secrets");
    if (!listEl) return;
    if (items.length === 0) {
      listEl.innerHTML = `<p class="empty-state">Keine aktiven Links.</p>`;
      return;
    }
    listEl.innerHTML = `<ul class="history-list">${items
      .map(
        (it) => `
      <li class="history-row" data-id="${it.id}">
        <span class="history-meta muted">${new Date(it.createdAt).toLocaleString("de-DE")} · gültig bis ${new Date(it.expiresAt).toLocaleString("de-DE")} · ${it.readCount}/${it.maxReads} gelesen${it.hasPassphrase ? " · Passphrase" : ""}${it.createdBy ? " · " + escapeHtml(it.createdBy) : ""}${secretStatusText(it)}</span>
        ${it.consumedAt ? "" : `<button type="button" class="btn btn-ghost secret-revoke-btn" data-perm="pass.loeschen" data-id="${it.id}">Widerrufen</button>`}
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

// Rechte (shared/perms-ui.js, Rechte-Katalog 2026-09-26): deaktiviert „Link erzeugen“ und
// „Widerrufen“ ohne Recht, auch nachdem die Liste neu gerendert wurde. Der Server prüft ohnehin.
fetch("/api/me")
  .then((r) => (r.ok ? r.json() : null))
  .then((me) => me && window.stackPerms && window.stackPerms.init(me))
  .catch(() => {});
