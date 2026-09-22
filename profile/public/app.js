const nameEl = document.getElementById("p-name");
const emailEl = document.getElementById("p-email");
const strasseEl = document.getElementById("p-strasse");
const plzEl = document.getElementById("p-plz");
const ortEl = document.getElementById("p-ort");
const telefonEl = document.getElementById("p-telefon");
const form = document.getElementById("profile-form");
const saveStatus = document.getElementById("save-status");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

async function load() {
  const res = await fetch("/api/profile");
  const data = await res.json();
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
    if (!res.ok) throw new Error();
    saveStatus.textContent = "Gespeichert.";
    setTimeout(() => (saveStatus.textContent = ""), 3000);
    loadVcard();
  } catch (err) {
    saveStatus.textContent = "Fehler beim Speichern.";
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
      area.innerHTML = `<p class="muted">${data.error || "Nicht verfügbar"}</p>`;
      return;
    }
    area.innerHTML = `
      <img src="${data.qr}" alt="Visitenkarte QR-Code" class="vcard-qr">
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
          <img src="${data.qr}" alt="">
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
