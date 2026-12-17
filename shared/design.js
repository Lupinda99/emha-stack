// Katalogseite: Klappkarten-Beispiel verdrahten (kein Inline-Skript, CSP script-src 'self').
window.stackFold.wire(document, { storageKey: "design.folds" });

// Zeichen aus dem gemeinsamen Satz (shared/icons.js): Platzhalter <span data-icon="name" data-size="18"> ersetzen
// und die Tafel aller Zeichen aus stackIcon.names bauen — was dort steht, gibt es.
if (window.stackIcon) {
  document.querySelectorAll("[data-icon]").forEach((el) => {
    el.outerHTML = window.stackIcon(el.dataset.icon, Number(el.dataset.size) || 16);
  });
  const tafel = document.getElementById("icon-tafel");
  if (tafel) {
    tafel.innerHTML = window.stackIcon.names
      .map((n) => `<li>${window.stackIcon(n, 20)}<span>${n}</span></li>`)
      .join("");
  }
}

// Kopieren und Aufdecken (shared/copy.js).
if (window.stackCopy) window.stackCopy.wire(document);
const revealBtn = document.getElementById("d12-reveal");
const copyBtn = document.getElementById("d12-copy");
const secret = document.getElementById("d12");
if (window.stackReveal && revealBtn && secret) window.stackReveal(revealBtn, secret);
if (window.stackCopy && copyBtn && secret) copyBtn.addEventListener("click", () => window.stackCopy(copyBtn, secret.value, { announce: "Passwort kopiert" }));
// Marke „Kopiert“ neben dem Auge (W3 Punkt 4): Auge links daneben → die Marke steht rechts bzw. entfällt.
const pwDemo = document.getElementById("demo-copy-pw");
const pwDemoEye = document.getElementById("demo-copy-pw-reveal");
if (window.stackReveal && pwDemo && pwDemoEye) window.stackReveal(pwDemoEye, pwDemo);

// Reiter-Beispiele: Pfeiltasten über alle Reiter einer Leiste (shared/tablist.js), Auswahl wandert mit.
if (window.wireTablist) {
  document.querySelectorAll('.catalog [role="tablist"]').forEach((list) => {
    window.wireTablist(list, (tab) => {
      list.querySelectorAll('[role="tab"]').forEach((t) => {
        t.setAttribute("aria-selected", String(t === tab));
        t.tabIndex = t === tab ? 0 : -1;
      });
      tab.focus();
    });
  });
}

// Ladezeile mit dem einen Ladewort (stackText aus dialog.js).
document.querySelectorAll(".catalog .stack-loading").forEach((el) => {
  if (window.stackText) el.textContent = window.stackText.LOADING;
});

// Ankreuzfeld im Zustand „teilweise" (lässt sich nur per Skript setzen).
document.querySelectorAll(".demo-indeterminate").forEach((el) => { el.indeterminate = true; });

// Beispiele für Rückfrage, Eingabe und Meldung (shared/dialog.js).
document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-demo]");
  if (!b || !window.stackDialog) return;
  const D = window.stackDialog;
  if (b.dataset.demo === "confirm") D.notice((await D.confirm("Eingang als geprüft markieren?")) ? "Bestätigt." : "Abgebrochen.");
  if (b.dataset.demo === "danger") D.notice((await D.confirm('Schrank „Serverraum" inkl. aller Geräte wirklich löschen?')) ? "Gelöscht (Beispiel)." : "Abgebrochen.");
  if (b.dataset.demo === "prompt") {
    const name = await D.prompt("Name des neuen Ordners:", { title: "Neuer Ordner", confirmLabel: "Anlegen" });
    D.notice(name === null ? "Abgebrochen." : `Angelegt: ${name}`);
  }
  if (b.dataset.demo === "notice") D.notice("3 Datensätze übernommen.");
  if (b.dataset.demo === "error") D.error("Speichern fehlgeschlagen — Verbindung unterbrochen.");
  if (b.dataset.demo === "open") {
    const dlg = D.open(
      `<form class="stack" novalidate>
        <div class="field"><label for="demo-dlg-name">Name</label><input id="demo-dlg-name" name="name" type="text" value=""></div>
        <div class="actions"><button type="submit" class="btn btn-primary">Speichern</button> <button type="button" class="btn btn-ghost" data-close>Abbrechen</button></div>
      </form>`,
      { title: "Beispiel: Kunde bearbeiten" }
    );
    const form = dlg.querySelector("form");
    dlg.querySelector("[data-close]").addEventListener("click", () => dlg.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!form.name.value.trim()) return D.fieldError(form, "Name fehlt. Bitte einen Namen eintragen.", "name");
      dlg.close();
      D.notice("Gespeichert (Beispiel).");
    });
  }
  if (b.dataset.demo === "drawer") {
    // Panel ohne Sperre: die Seite daneben bleibt bedienbar, Esc im Panel schließt.
    const p = D.open(
      `<div class="sidepanel-head"><h2>Beispiel: Benutzer</h2><button type="button" class="btn-icon" data-close aria-label="Schließen">${window.stackIcon ? window.stackIcon("close") : "×"}</button></div>
      <div class="sidepanel-body stack">
        <div class="field"><label for="demo-drawer-name">Name</label><input id="demo-drawer-name" type="text" value="Erika Muster"></div>
        <p class="hint">Die Seite links bleibt bedienbar — scrollen, klicken, weiterlesen.</p>
      </div>`,
      { drawer: true }
    );
    p.querySelector("[data-close]").addEventListener("click", () => p.close());
  }
});

// Arbeitsfläche: Anteile der Betriebszustands-Balken (data-w → --w). In doku und tickets macht das shared/work-shell.js.
document.querySelectorAll(".health-bar > [data-w]").forEach((el) => { el.style.setProperty("--w", el.dataset.w); });
