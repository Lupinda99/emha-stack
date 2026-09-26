const nameEl = document.getElementById("p-name");
const emailEl = document.getElementById("p-email");
const strasseEl = document.getElementById("p-strasse");
const plzEl = document.getElementById("p-plz");
const ortEl = document.getElementById("p-ort");
const telefonEl = document.getElementById("p-telefon");
const form = document.getElementById("profile-form");
const saveStatus = document.getElementById("save-status");

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Der QR-Code kommt als PNG-Data-URL vom eigenen Server; alles andere nicht als src einsetzen.
function qrSrc(v) {
  return typeof v === "string" && v.startsWith("data:image/png;base64,") ? v : "";
}

async function load() {
  let data;
  try {
    const res = await fetch("/api/profile");
    data = await res.json();
    if (!res.ok) throw new Error();
  } catch (err) {
    nameEl.removeAttribute("aria-busy");
    emailEl.removeAttribute("aria-busy");
    saveStatus.textContent = "Profil konnte nicht geladen werden.";
    return;
  }
  nameEl.removeAttribute("aria-busy");
  emailEl.removeAttribute("aria-busy");
  nameEl.textContent = data.name || "-";
  emailEl.textContent = data.email || "-";
  strasseEl.value = data.strasse || "";
  plzEl.value = data.plz || "";
  ortEl.value = data.ort || "";
  telefonEl.value = data.telefon || "";
}

form.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  saveStatus.textContent = "Speichere...";
  try {
    const res = await fetch("/api/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        strasse: strasseEl.value.trim(),
        plz: plzEl.value.trim(),
        ort: ortEl.value.trim(),
        telefon: telefonEl.value.trim(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Fehler beim Speichern.");
    saveStatus.textContent = "Gespeichert.";
    setTimeout(() => (saveStatus.textContent = ""), 3000);
    loadVcard();
  } catch (err) {
    // Bei einer abgelehnten PLZ/Telefonnummer (400) sieht man jetzt, WARUM — statt nur "Fehler
    // beim Speichern" ohne jeden Hinweis, welches Feld gemeint ist (A7-Audit profile:28-40).
    saveStatus.textContent = err.message || "Fehler beim Speichern.";
  }
});

async function loadVcard() {
  const area = document.getElementById("vcard-area");
  try {
    const res = await fetch("/api/vcard-qr");
    const data = await res.json();
    area.removeAttribute("role");
    area.removeAttribute("aria-busy");
    if (!res.ok) {
      area.innerHTML = `<p class="muted">${escapeHtml(data.error || "Nicht verfügbar")}</p>`;
      return;
    }
    area.innerHTML = `
      <img src="${qrSrc(data.qr)}" alt="Visitenkarte QR-Code" class="vcard-qr">
      <div class="vcard-details muted">
        <div>${escapeHtml(data.name)}</div>
        ${data.phone ? `<div>${escapeHtml(data.phone)}</div>` : ""}
        ${data.email ? `<div>${escapeHtml(data.email)}</div>` : ""}
      </div>
      <button type="button" class="btn btn-ghost" id="print-vcard-btn">Drucken</button>
    `;
    document.getElementById("print-vcard-btn").addEventListener("click", () => {
      document.getElementById("print-area").innerHTML = `
        <div class="vcard-print">
          <img src="${qrSrc(data.qr)}" alt="">
          <div>
            <div class="vp-name">${escapeHtml(data.name)}</div>
            ${data.phone ? `<div>${escapeHtml(data.phone)}</div>` : ""}
            ${data.email ? `<div>${escapeHtml(data.email)}</div>` : ""}
          </div>
        </div>
      `;
      window.print();
    });
  } catch (err) {
    area.removeAttribute("role");
    area.removeAttribute("aria-busy");
    area.innerHTML = `<p class="muted">Fehler beim Laden.</p>`;
  }
}

load();
loadVcard();
