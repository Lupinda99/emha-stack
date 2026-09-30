// Katalogseite: Klappkarten-Beispiel verdrahten (kein Inline-Skript, CSP script-src 'self').
window.stackFold.wire(document, { storageKey: "design.folds" });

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
});

// Arbeitsfläche: Anteile der Betriebszustands-Balken (data-w → --w). In doku und tickets macht das shared/work-shell.js.
document.querySelectorAll(".health-bar > [data-w]").forEach((el) => { el.style.setProperty("--w", el.dataset.w); });
