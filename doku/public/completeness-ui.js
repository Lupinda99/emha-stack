// Doku-Reifegrad (Spec §6.2) — Einordnung und Abruf für die Karte Dokumentation im Kunden-Überblick
// (customer-overview-ui.js, dort mit Prüfliste), Kurzform in der Kundenliste.
//
// Eigene Datei: die Bewertung selbst steht serverseitig in `lib/completeness.js`, hier wird nur
// angezeigt, was `GET /api/customers/:id/completeness` zurückgibt. app.js hängt beides nur an
// seine Platzhalter.
//
// Benutzt aus app.js: api, escapeHtml, loadingTextHtml.

// Der Reifegrad ist eine Zahl mit einer Meinung dahinter — deshalb steht neben dem Prozentwert
// immer ein Wort (Hausregel: Status nie nur über die Farbe). Doku-Lücken sind Arbeit, kein Ausfall:
// „lückenhaft“ ist eine Warnung (gelb), Rot bleibt Alarmen, Offline-Geräten und fehlgeschlagenen
// Vorgängen vorbehalten (DK-04). Gut gepflegt ist leise (ok ist leise), brauchbar neutral.
function completenessLevel(score) {
  if (score >= 85) return { word: "gut gepflegt", sign: "✓", cls: "st-text st-ok is-quiet" };
  if (score >= 60) return { word: "brauchbar", sign: "~", cls: "st-text st-none" };
  return { word: "lückenhaft", sign: "!", cls: "st-text st-warn" };
}

// Bewusst ohne Zwischenspeicher: der Reifegrad ist genau die Zahl, die sich ändert, während man
// arbeitet — ein zwischengespeicherter Wert würde nach dem Nachtragen einer Lücke weiter „72 %"
// behaupten. Beide Einhängungen laden für sich nach und halten die Ansicht darüber nie auf.
//
// Zwei Routen, zwei Zwecke: die Einzelabfrage liefert zusätzlich die Prüfliste (nur die Kachel
// braucht sie), die Sammelabfrage nur den Prozentwert für alle Kunden auf einmal.
function loadCompleteness(customerId) {
  return api(`/api/customers/${customerId}/completeness`);
}

function completenessBadgeHtml(score) {
  const level = completenessLevel(score);
  return `<span class="${level.cls}" title="Doku-Reifegrad: ${escapeHtml(level.word)}"><span aria-hidden="true">${escapeHtml(
    level.sign
  )}</span> Doku ${score}&nbsp;%</span>`;
}

// Spalte „Doku-Stand" der Kundenliste — für ALLE Zeilen mit EINER Anfrage
// (`/api/customer-completeness`). Je Zeile eine eigene Anfrage hätte pro Kunde rund ein Dutzend
// Zählabfragen ausgelöst; die Sammelroute rechnet dieselben Zahlen in vier Abfragen für den
// ganzen Bestand. Bewusst nicht Teil des Listenaufbaus: die Liste steht sofort, die Zahlen
// tropfen nach. Liefert eine Map customer_id (als Text) → Prozent; Kunden ohne Wert fehlen in
// der Map (die Liste zeigt dann „–" statt eine 0 zu behaupten). Ein Fehler geht an den Aufrufer.
async function loadCompletenessScores() {
  const items = (await api("/api/customer-completeness")).items || [];
  return new Map(items.map((i) => [String(i.customer_id), Number(i.score) || 0]));
}
