// Standard-Szenarien für „Standard-Szenarien einfügen“. Praxistaugliche Sofortmaßnahmen für den
// Nicht-Techniker vor Ort, angelehnt an das BSI-Muster „IT-Notfallkarte". Mehrzeilige Felder sind
// eine Zeile je Schritt; die Nummerierung entsteht erst in der Anzeige und im Druck.
"use strict";

const SCENARIO_KINDS = ["ransomware", "stromausfall", "internetausfall", "datenverlust", "hardwaredefekt", "sonstiges"];

const SCENARIO_KIND_LABELS = {
  ransomware: "Ransomware / Verschlüsselung",
  stromausfall: "Stromausfall",
  internetausfall: "Internetausfall",
  datenverlust: "Datenverlust",
  hardwaredefekt: "Hardwaredefekt",
  sonstiges: "Sonstiges",
};

const STANDARD_SCENARIOS = [
  {
    kind: "ransomware",
    title: "Ransomware / Verschlüsselung",
    immediate_steps: [
      "Netzwerkkabel des betroffenen Geräts ziehen und WLAN ausschalten – das Gerät NICHT herunterfahren und nicht neu starten.",
      "Sofort das Systemhaus (Bereitschaft) anrufen, siehe Kontaktliste – auch nachts und am Wochenende.",
      "Foto vom Bildschirm machen (Erpresserschreiben, Dateinamen, Uhrzeit).",
      "Alle Kolleginnen und Kollegen warnen: keine Anhänge öffnen, keine Links anklicken, verdächtige Geräte ebenfalls vom Netz trennen.",
      "Notieren: Wer hat was wann bemerkt? Welche Geräte sind betroffen? Welche Meldungen wurden angezeigt?",
      "Geschäftsführung informieren; bei personenbezogenen Daten Meldepflicht (72 Stunden) prüfen lassen.",
    ].join("\n"),
    dont_do: [
      "Kein Lösegeld zahlen und keinen Kontakt zu den Erpressern aufnehmen.",
      "Keine Passwörter an betroffenen Geräten eingeben.",
      "Keine Backups an das betroffene Netz anschließen, bevor das Systemhaus es freigibt.",
      "Nichts löschen, formatieren oder „reparieren“ – Spuren werden für die Analyse gebraucht.",
    ].join("\n"),
    escalation: "Systemhaus-Bereitschaft → Geschäftsführung → Cyber-Versicherung → ggf. Polizei (Zentrale Ansprechstelle Cybercrime) und Datenschutzbeauftragte(r).",
  },
  {
    kind: "stromausfall",
    title: "Stromausfall",
    immediate_steps: [
      "Prüfen, ob nur ein Raum, das Gebäude oder die ganze Straße betroffen ist (Sicherungskasten, Nachbarn, Netzbetreiber-Störungsnummer).",
      "USV-Anzeige am Server prüfen: Restlaufzeit ablesen. Bei weniger als 15 Minuten Restlaufzeit den Wiederanlaufplan rückwärts ausführen: erst Anwendungen/Dienste, dann Server, dann Speicher (NAS/SAN), zuletzt Netzwerk.",
      "Systemhaus informieren, sobald der Ausfall voraussichtlich länger als 30 Minuten dauert.",
      "Nach Rückkehr des Stroms 10 Minuten warten (Spannungsschwankungen), dann Geräte in der Wiederanlauf-Reihenfolge aus dem Handbuch einschalten: Netzwerk → Speicher → Server → Dienste → Arbeitsplätze.",
      "Nach dem Wiederanlauf prüfen: Telefonie, Internet, Dateizugriff, wichtigste Fachanwendung.",
    ].join("\n"),
    dont_do: [
      "Server nicht einfach über den Netzschalter ausschalten, solange die USV noch trägt.",
      "Keine privaten Verlängerungskabel oder Mehrfachstecker an Serverkomponenten.",
      "Nicht alle Geräte gleichzeitig einschalten (Einschaltstrom, Reihenfolge der Abhängigkeiten).",
    ].join("\n"),
    escalation: "IT-Verantwortliche(r) Kunde → Systemhaus-Bereitschaft → Elektrofachbetrieb / Netzbetreiber.",
  },
  {
    kind: "internetausfall",
    title: "Internetausfall",
    immediate_steps: [
      "Router/Firewall prüfen: Leuchten die Status-LEDs? Einmal 30 Sekunden stromlos machen und neu starten.",
      "Prüfen, ob auch das Telefon (VoIP) betroffen ist – dann Mobiltelefone für erreichbare Nummern nutzen und Anrufweiterleitung beim Anbieter aktivieren.",
      "Störungsnummer des Internetanbieters anrufen (siehe Kontaktliste), Kundennummer und Anschlusskennung bereithalten.",
      "Mobilfunk-Fallback aktivieren: Hotspot am Diensthandy oder LTE-Router, falls vorhanden – nur für dringende Arbeiten.",
      "Systemhaus informieren, wenn die Störung länger als 1 Stunde dauert oder Cloud-Dienste betroffen sind.",
    ].join("\n"),
    dont_do: [
      "Keine Einstellungen am Router oder an der Firewall ändern.",
      "Keine fremden USB-Sticks oder Hotspots an Firmengeräte anschließen, um „schnell online“ zu kommen.",
    ].join("\n"),
    escalation: "IT-Verantwortliche(r) Kunde → Internetanbieter (Störungsnummer) → Systemhaus-Bereitschaft.",
  },
  {
    kind: "datenverlust",
    title: "Datenverlust / versehentliches Löschen",
    immediate_steps: [
      "Sofort aufhören, am betroffenen Gerät oder Laufwerk zu arbeiten – nichts mehr speichern, nichts mehr kopieren.",
      "Notieren: Welche Dateien/Ordner fehlen? Seit wann? Wer hat zuletzt daran gearbeitet?",
      "Papierkorb und Vorgängerversionen (Rechtsklick → „Vorgängerversionen wiederherstellen“) prüfen – nur lesend.",
      "Systemhaus anrufen; es prüft die letzte Sicherung (Datum und Uhrzeit) und stellt gezielt wieder her.",
      "Bei defektem Datenträger: Gerät ausschalten und nicht weiter einschalten (Datenrettung).",
    ].join("\n"),
    dont_do: [
      "Keine Datenrettungs-Tools aus dem Internet installieren.",
      "Nicht selbst aus dem Backup „zurückkopieren“ – ein falscher Stand überschreibt sonst den richtigen.",
      "Keine defekte Festplatte öffnen oder mehrfach neu starten.",
    ].join("\n"),
    escalation: "IT-Verantwortliche(r) Kunde → Systemhaus-Bereitschaft → Datenrettungsdienst.",
  },
];

module.exports = { SCENARIO_KINDS, SCENARIO_KIND_LABELS, STANDARD_SCENARIOS };
