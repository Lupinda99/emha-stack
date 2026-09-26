// Meldepflichten und Fristen-Uhr (Tiefe-Runde emergency, Audit S3 E4). Reine Logik, kein I/O.
//
// Fachlich orientiert an DSGVO Art. 33/34 und NIS2 in der deutschen Umsetzung (§ 32 BSIG in der
// Fassung des NIS2UmsuCG). Das ist eine sachliche Orientierung für den Ernstfall, KEINE
// Rechtsberatung: ob eine Meldung wirklich nötig ist, entscheidet der Kunde als Verantwortlicher
// (bei Datenschutz mit seiner/seinem Datenschutzbeauftragten). Die Oberfläche sagt das überall, wo
// Fristen stehen (DISCLAIMER).
//
// Bausteine:
//   - Einstufung je Kunde (`profile`): NIS2-Klasse, KRITIS, zuständige Datenschutz-Aufsicht,
//     Cyberversicherung mit Meldefrist und Hotline.
//   - Meldepflicht-Matrix je Kunde (`duties`): aus STANDARD_DUTIES übernommen und anpassbar. Hat ein
//     Kunde keine eigenen Zeilen, gilt die Standard-Matrix — die Fristen-Uhr funktioniert damit ab
//     dem ersten Vorfall, ohne dass vorher jemand etwas pflegen musste.
//   - Fristen-Uhr je Vorfall (`dutyClock`): Start = Kenntnisnahme (änderbar), je Pflicht Frist,
//     Restzeit und Stand aus dem Meldeprotokoll.
"use strict";

const HOUR_MS = 60 * 60 * 1000;

const DISCLAIMER =
  "Sachliche Orientierung an DSGVO und NIS2 (§ 32 BSIG), keine Rechtsberatung. Ob gemeldet werden muss, entscheidet der Kunde als Verantwortlicher — im Zweifel mit Datenschutzbeauftragten und Rechtsberatung klären.";

const NIS2_CLASSES = ["", "nicht_betroffen", "wichtig", "besonders_wichtig"];
const NIS2_CLASS_LABELS = {
  "": "noch nicht eingestuft",
  nicht_betroffen: "nicht betroffen",
  wichtig: "wichtige Einrichtung",
  besonders_wichtig: "besonders wichtige Einrichtung",
};

// Zuständige Datenschutz-Aufsicht für nicht-öffentliche Stellen je Bundesland. Adressen ändern
// sich gelegentlich — die Oberfläche sagt deshalb „vor der Meldung prüfen“.
const DPA_AUTHORITIES = {
  BW: { name: "Landesbeauftragte(r) für Datenschutz und Informationsfreiheit Baden-Württemberg", url: "https://www.baden-wuerttemberg.datenschutz.de" },
  BY: { name: "Bayerisches Landesamt für Datenschutzaufsicht (BayLDA)", url: "https://www.lda.bayern.de" },
  BE: { name: "Berliner Beauftragte(r) für Datenschutz und Informationsfreiheit", url: "https://www.datenschutz-berlin.de" },
  BB: { name: "Landesbeauftragte(r) für den Datenschutz und für das Recht auf Akteneinsicht Brandenburg", url: "https://www.lda.brandenburg.de" },
  HB: { name: "Landesbeauftragte(r) für Datenschutz und Informationsfreiheit Bremen", url: "https://www.datenschutz.bremen.de" },
  HH: { name: "Hamburgische(r) Beauftragte(r) für Datenschutz und Informationsfreiheit", url: "https://datenschutz-hamburg.de" },
  HE: { name: "Hessische(r) Beauftragte(r) für Datenschutz und Informationsfreiheit", url: "https://datenschutz.hessen.de" },
  MV: { name: "Landesbeauftragte(r) für Datenschutz und Informationsfreiheit Mecklenburg-Vorpommern", url: "https://www.datenschutz-mv.de" },
  NI: { name: "Landesbeauftragte(r) für den Datenschutz Niedersachsen", url: "https://www.lfd.niedersachsen.de" },
  NW: { name: "Landesbeauftragte(r) für Datenschutz und Informationsfreiheit Nordrhein-Westfalen", url: "https://www.ldi.nrw.de" },
  RP: { name: "Landesbeauftragte(r) für den Datenschutz und die Informationsfreiheit Rheinland-Pfalz", url: "https://www.datenschutz.rlp.de" },
  SL: { name: "Unabhängiges Datenschutzzentrum Saarland", url: "https://www.datenschutz.saarland.de" },
  SN: { name: "Sächsische(r) Datenschutz- und Transparenzbeauftragte(r)", url: "https://www.datenschutz.sachsen.de" },
  ST: { name: "Landesbeauftragte(r) für den Datenschutz Sachsen-Anhalt", url: "https://datenschutz.sachsen-anhalt.de" },
  SH: { name: "Unabhängiges Landeszentrum für Datenschutz Schleswig-Holstein (ULD)", url: "https://www.datenschutzzentrum.de" },
  TH: { name: "Thüringer Landesbeauftragte(r) für den Datenschutz und die Informationsfreiheit", url: "https://www.tlfdi.de" },
};

// Auslöser einer Pflicht — wann sie in einem Vorfall zählt:
//   personal_data       personenbezogene Daten betroffen (Einschätzung „ja“, „ja, hohes Risiko“, „unklar“)
//   personal_data_high  voraussichtlich hohes Risiko für die Betroffenen
//   significant         erheblicher Sicherheitsvorfall im Sinne von NIS2 (nur bei NIS2-Einrichtungen)
//   security            jeder Sicherheitsvorfall (Versicherung)
//   optional            empfohlen, keine Pflicht (Strafanzeige, Bank)
const TRIGGERS = ["personal_data", "personal_data_high", "significant", "security", "optional"];
const TRIGGER_LABELS = {
  personal_data: "personenbezogene Daten betroffen",
  personal_data_high: "hohes Risiko für betroffene Personen",
  significant: "erheblicher Sicherheitsvorfall (NIS2)",
  security: "jeder Sicherheitsvorfall",
  optional: "empfohlen, keine Pflicht",
};
// Besondere Fristregeln (sonst: deadline_hours ab Kenntnisnahme, leer = „unverzüglich“).
//   month_after_report  einen Monat nach der Meldung (NIS2-Abschlussmeldung, § 32 Abs. 1 Nr. 4 BSIG)
//   from_profile        Frist aus der Einstufung (Meldefrist der Cyberversicherung)
const DEADLINE_RULES = ["", "month_after_report", "from_profile"];

// Standard-Matrix. `key` ist die feste Kennung (Protokoll, Fristen-Uhr), alles andere lässt sich je
// Kunde anpassen.
const STANDARD_DUTIES = [
  {
    key: "dsgvo33",
    label: "Meldung an die Datenschutz-Aufsichtsbehörde",
    recipient: "Zuständige Datenschutz-Aufsichtsbehörde (siehe Einstufung)",
    legal_basis: "Art. 33 DSGVO",
    deadline_hours: 72,
    deadline_rule: "",
    trigger: "personal_data",
    channel: "Online-Meldeformular der Aufsichtsbehörde",
    notes: "Frist 72 Stunden ab Kenntnis der Verletzung. Entfällt nur, wenn die Verletzung voraussichtlich zu keinem Risiko für die Betroffenen führt — diese Entscheidung mit Begründung festhalten (Art. 33 Abs. 5). Meldet der Kunde als Verantwortlicher; das Systemhaus liefert die technischen Angaben zu.",
  },
  {
    key: "dsgvo34",
    label: "Benachrichtigung der betroffenen Personen",
    recipient: "Betroffene Personen (Kunden, Beschäftigte, Patienten …)",
    legal_basis: "Art. 34 DSGVO",
    deadline_hours: null,
    deadline_rule: "",
    trigger: "personal_data_high",
    channel: "Brief, E-Mail oder — bei unverhältnismäßigem Aufwand — öffentliche Bekanntmachung",
    notes: "Unverzüglich, wenn die Verletzung voraussichtlich ein hohes Risiko für die persönlichen Rechte und Freiheiten zur Folge hat. In klarer, einfacher Sprache: was passiert ist, welche Folgen drohen, was getan wird, Ansprechpartner.",
  },
  {
    key: "nis2_early",
    label: "Frühe Erstmeldung an das BSI",
    recipient: "BSI (Meldestelle)",
    legal_basis: "§ 32 Abs. 1 Nr. 1 BSIG (NIS2)",
    deadline_hours: 24,
    deadline_rule: "",
    trigger: "significant",
    channel: "BSI-Meldeportal (setzt die Registrierung nach § 33 BSIG voraus)",
    notes: "Spätestens 24 Stunden nach Kenntnis eines erheblichen Sicherheitsvorfalls, mit Angabe, ob ein rechtswidriger oder böswilliger Eingriff vermutet wird und ob grenzüberschreitende Auswirkungen möglich sind. Das BSI-Meldeportal setzt voraus, dass die Einrichtung nach § 33 BSIG beim BSI registriert ist — die Registrierung vorab erledigen, nicht erst im Vorfall.",
  },
  {
    key: "nis2_report",
    label: "Meldung des Sicherheitsvorfalls an das BSI",
    recipient: "BSI (Meldestelle)",
    legal_basis: "§ 32 Abs. 1 Nr. 2 BSIG (NIS2)",
    deadline_hours: 72,
    deadline_rule: "",
    trigger: "significant",
    channel: "BSI-Meldeportal (setzt die Registrierung nach § 33 BSIG voraus)",
    notes: "Spätestens 72 Stunden nach Kenntnis: Bestätigung oder Aktualisierung der Erstmeldung, erste Bewertung (Schweregrad, Auswirkungen, Kompromittierungsindikatoren).",
  },
  {
    key: "nis2_final",
    label: "Abschlussmeldung an das BSI",
    recipient: "BSI (Meldestelle)",
    legal_basis: "§ 32 Abs. 1 Nr. 4 BSIG (NIS2)",
    deadline_hours: null,
    deadline_rule: "month_after_report",
    trigger: "significant",
    channel: "BSI-Meldeportal (setzt die Registrierung nach § 33 BSIG voraus)",
    notes: "Spätestens einen Monat nach der Meldung: ausführliche Beschreibung, Art der Bedrohung bzw. Ursache, getroffene Abhilfemaßnahmen, ggf. grenzüberschreitende Auswirkungen. Dauert der Vorfall noch an, stattdessen eine Fortschrittsmeldung.",
  },
  {
    key: "insurance",
    label: "Schadenmeldung an die Cyberversicherung",
    recipient: "Cyberversicherung (siehe Einstufung)",
    legal_basis: "Versicherungsbedingungen (Obliegenheit)",
    deadline_hours: null,
    deadline_rule: "from_profile",
    trigger: "security",
    channel: "Schaden-Hotline der Versicherung",
    notes: "Frist und Weg stehen in der Police. Viele Versicherer verlangen den Anruf VOR eigenen Wiederherstellungsschritten und stellen Forensik und Krisenberatung.",
  },
  {
    key: "police",
    label: "Strafanzeige (Zentrale Ansprechstelle Cybercrime)",
    recipient: "Zentrale Ansprechstelle Cybercrime (ZAC) des Landeskriminalamts",
    legal_basis: "freiwillig, empfohlen",
    deadline_hours: null,
    deadline_rule: "",
    trigger: "optional",
    channel: "Telefon der ZAC des Bundeslandes",
    notes: "Empfohlen bei Erpressung, Datendiebstahl und Betrug; die Versicherung fragt oft nach dem Aktenzeichen.",
  },
  {
    key: "bank",
    label: "Hausbank (bei Zahlungsbetrug)",
    recipient: "Hausbank des Kunden",
    legal_basis: "freiwillig, bei Zahlungsbetrug",
    deadline_hours: null,
    deadline_rule: "",
    trigger: "optional",
    channel: "Sperr-/Betrugs-Hotline der Bank",
    notes: "Sofort bei manipulierten Überweisungen oder Zahlungsdaten — Rückruf von Zahlungen geht nur in den ersten Stunden.",
  },
];
const STANDARD_KEYS = STANDARD_DUTIES.map((d) => d.key);

// Einschätzung im Vorfall (wird im Vorfall-Modus von doku oder in emergency gesetzt).
const PERSONAL_DATA_VALUES = ["unklar", "nein", "ja", "ja_hoch"];
const PERSONAL_DATA_LABELS = { unklar: "unklar", nein: "nein", ja: "ja", ja_hoch: "ja, voraussichtlich hohes Risiko" };
const SIGNIFICANT_VALUES = ["unklar", "nein", "ja"];
const SIGNIFICANT_LABELS = { unklar: "unklar", nein: "nein", ja: "ja" };
const OUTCOMES = ["gemeldet", "nicht_erforderlich"];
const OUTCOME_LABELS = { gemeldet: "gemeldet", nicht_erforderlich: "nicht erforderlich (begründet)" };

function nis2Applies(profile) {
  const p = profile || {};
  if (p.kritis) return "ja";
  if (p.nis2_class === "wichtig" || p.nis2_class === "besonders_wichtig") return "ja";
  if (p.nis2_class === "nicht_betroffen") return "nein";
  return "unklar";
}

function hasInsurance(profile) {
  const p = profile || {};
  return !!(String(p.insurer || "").trim() || String(p.insurance_hotline || "").trim());
}

function addMonthUtc(ts) {
  const d = new Date(ts);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 1);
  // 31. Januar + 1 Monat → 28./29. Februar statt 3. März.
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d.getTime();
}

// Gilt eine Pflicht für diesen Kunden überhaupt? → { applies: bool, check: bool, reason }
//   check = Einstufung fehlt, Pflicht vorsichtshalber mitführen.
function applicability(duty, profile) {
  if (duty.trigger === "significant") {
    const n = nis2Applies(profile);
    if (n === "nein") return { applies: false, check: false, reason: "Kunde laut Einstufung nicht NIS2-pflichtig" };
    if (n === "unklar") return { applies: true, check: true, reason: "NIS2-Einstufung fehlt — vorsichtshalber mitgeführt" };
    return { applies: true, check: false, reason: "" };
  }
  if (duty.deadline_rule === "from_profile" || duty.key === "insurance") {
    if (!hasInsurance(profile)) return { applies: false, check: false, reason: "keine Cyberversicherung hinterlegt" };
  }
  return { applies: true, check: false, reason: "" };
}

// Trifft der Auslöser nach der Einschätzung im Vorfall zu? → "ja" | "pruefen" | "nein"
function triggerState(duty, incident) {
  const pd = (incident && incident.personal_data) || "unklar";
  const sig = (incident && incident.significant) || "unklar";
  switch (duty.trigger) {
    case "personal_data":
      return pd === "nein" ? "nein" : pd === "unklar" ? "pruefen" : "ja";
    case "personal_data_high":
      return pd === "ja_hoch" ? "ja" : pd === "nein" ? "nein" : "pruefen";
    case "significant":
      return sig === "nein" ? "nein" : sig === "unklar" ? "pruefen" : "ja";
    case "security":
      return "ja";
    default:
      return "optional";
  }
}

// Frist einer Pflicht als Zeitstempel (oder null = „unverzüglich“ bzw. keine feste Frist).
function dueAtOf(duty, { awareAt, profile, notificationsByKey }) {
  if (!awareAt) return null;
  if (duty.deadline_rule === "month_after_report") {
    const report = latestOutcome(notificationsByKey.get("nis2_report"));
    // Solange die 72-h-Meldung fehlt, rechnet die Uhr vorsichtig ab deren Frist.
    const base = report && report.outcome === "gemeldet" ? report.reported_at : awareAt + 72 * HOUR_MS;
    return addMonthUtc(base);
  }
  let hours = duty.deadline_hours;
  if (duty.deadline_rule === "from_profile") hours = profile && profile.insurance_deadline_hours != null ? Number(profile.insurance_deadline_hours) : null;
  if (hours == null || !Number.isFinite(Number(hours))) return null;
  return awareAt + Number(hours) * HOUR_MS;
}

function latestOutcome(list) {
  if (!list || list.length === 0) return null;
  return [...list].sort((a, b) => (b.reported_at || 0) - (a.reported_at || 0) || (b.id || 0) - (a.id || 0))[0];
}

// Die Matrix, mit der ein Kunde tatsächlich arbeitet: eigene aktive Zeilen, sonst der Standard.
function effectiveDuties(stored) {
  const own = (stored || []).filter((d) => d.active === undefined || d.active === null || Number(d.active) === 1 || d.active === true);
  if ((stored || []).length > 0) return own;
  return STANDARD_DUTIES.map((d, i) => ({ ...d, id: null, order_index: i, active: 1, standard: true }));
}

function deadlineTextOf(duty, profile) {
  if (duty.deadline_rule === "month_after_report") return "1 Monat nach der Meldung";
  if (duty.deadline_rule === "from_profile") {
    return profile && profile.insurance_deadline_hours != null ? `${String(profile.insurance_deadline_hours).replace(".", ",")} h laut Police` : "laut Police (Frist nicht hinterlegt)";
  }
  if (duty.deadline_hours != null) return `${String(duty.deadline_hours).replace(".", ",")} h ab Kenntnis`;
  return duty.trigger === "optional" ? "keine Frist" : "unverzüglich";
}

// Meldepflicht-Matrix für Anzeige und Druck: jede Pflicht mit „gilt für diesen Kunden?“.
function dutyMatrix(profile, stored) {
  return effectiveDuties(stored).map((d) => {
    const app = applicability(d, profile);
    return {
      id: d.id ?? null,
      key: d.key,
      label: d.label,
      recipient: d.recipient || "",
      legalBasis: d.legal_basis || "",
      deadlineHours: d.deadline_hours ?? null,
      deadlineRule: d.deadline_rule || "",
      deadlineText: deadlineTextOf(d, profile),
      trigger: d.trigger,
      triggerLabel: TRIGGER_LABELS[d.trigger] || d.trigger,
      channel: d.channel || "",
      notes: d.notes || "",
      standard: !!d.standard,
      applies: app.applies,
      check: app.check,
      reason: app.reason,
    };
  });
}

// Einstufung für Anzeige (UI, doku-Vorfall, PDF).
function profileSummary(profile) {
  const p = profile || {};
  const dpa = DPA_AUTHORITIES[p.dpa_state] || null;
  return {
    classified: !!p.nis2_class,
    nis2Class: p.nis2_class || "",
    nis2Label: NIS2_CLASS_LABELS[p.nis2_class || ""] || "",
    kritis: !!p.kritis,
    nis2: nis2Applies(p),
    dpaState: p.dpa_state || "",
    dpaName: dpa ? dpa.name : "",
    dpaUrl: dpa ? dpa.url : "",
    dpaContact: p.dpa_contact || "",
    insurer: p.insurer || "",
    insurancePolicy: p.insurance_policy || "",
    insuranceHotline: p.insurance_hotline || "",
    insuranceDeadlineHours: p.insurance_deadline_hours ?? null,
    notes: p.notes || "",
  };
}

function fmtRemaining(ms) {
  const abs = Math.abs(ms);
  const days = Math.floor(abs / (24 * HOUR_MS));
  const hours = Math.floor((abs % (24 * HOUR_MS)) / HOUR_MS);
  const minutes = Math.floor((abs % HOUR_MS) / 60000);
  if (days > 0) return `${days} ${days === 1 ? "Tag" : "Tage"} ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

// Fristen-Uhr eines Vorfalls.
//   incident: { aware_at, personal_data, significant }
//   duties: Matrix des Kunden (gespeichert oder leer → Standard)
//   notifications: Meldeprotokoll des Vorfalls [{ id, duty_key, outcome, reported_at, … }]
// → { rows: [...], excluded: [...], summary: { open, overdue, next } }
// rows[i].state: "gemeldet" | "nicht_erforderlich" | "entfaellt" | "offen" | "ueberfaellig" |
//                "unverzueglich" | "pruefen" | "optional"
function dutyClock({ incident, duties, notifications = [], profile = null, now = Date.now() }) {
  const awareAt = incident && incident.aware_at ? Number(incident.aware_at) : null;
  const byKey = new Map();
  for (const n of notifications) {
    if (!byKey.has(n.duty_key)) byKey.set(n.duty_key, []);
    byKey.get(n.duty_key).push(n);
  }
  const rows = [];
  const excluded = [];
  for (const duty of effectiveDuties(duties)) {
    const app = applicability(duty, profile);
    if (!app.applies) {
      excluded.push({ key: duty.key, label: duty.label, reason: app.reason });
      continue;
    }
    const trig = triggerState(duty, incident);
    const last = latestOutcome(byKey.get(duty.key));
    const dueAt = dueAtOf(duty, { awareAt, profile, notificationsByKey: byKey });
    let state;
    if (last && last.outcome === "gemeldet") state = "gemeldet";
    else if (last && last.outcome === "nicht_erforderlich") state = "nicht_erforderlich";
    else if (trig === "nein") state = "entfaellt";
    else if (trig === "optional") state = "optional";
    // Ohne feste Frist und mit offener Einschätzung (Art. 34: hohes Risiko?) ist das eine Prüffrage,
    // kein Alarm — sonst stünde jeder Vorfall mit „personenbezogene Daten: ja“ sofort als überfällig da.
    else if (dueAt == null) state = trig === "pruefen" ? "pruefen" : "unverzueglich";
    else state = now > dueAt ? "ueberfaellig" : "offen";
    const deadlineText = deadlineTextOf(duty, profile);
    rows.push({
      key: duty.key,
      label: duty.label,
      recipient: duty.recipient || "",
      legalBasis: duty.legal_basis || "",
      channel: duty.channel || "",
      notes: duty.notes || "",
      trigger: duty.trigger,
      triggerState: trig,
      check: app.check || trig === "pruefen",
      checkReason: app.check ? app.reason : trig === "pruefen" ? `Einschätzung offen: ${TRIGGER_LABELS[duty.trigger] || duty.trigger}?` : "",
      deadlineText,
      dueAt,
      remainingMs: dueAt == null ? null : dueAt - now,
      remainingText: dueAt == null ? "" : `${now > dueAt ? "überfällig seit " : "noch "}${fmtRemaining(dueAt - now)}`,
      state,
      last: last ? { outcome: last.outcome, reportedAt: last.reported_at, reportedBy: last.reported_by || "", recipient: last.recipient || "", reference: last.reference || "" } : null,
    });
  }
  const pending = rows.filter((r) => r.state === "offen" || r.state === "ueberfaellig" || r.state === "unverzueglich");
  const next = pending.filter((r) => r.dueAt != null).sort((a, b) => a.dueAt - b.dueAt)[0] || null;
  return {
    rows,
    excluded,
    summary: {
      open: pending.length,
      overdue: rows.filter((r) => r.state === "ueberfaellig").length,
      next: next ? { key: next.key, label: next.label, dueAt: next.dueAt } : null,
    },
  };
}

module.exports = {
  DISCLAIMER,
  NIS2_CLASSES,
  NIS2_CLASS_LABELS,
  DPA_AUTHORITIES,
  TRIGGERS,
  TRIGGER_LABELS,
  DEADLINE_RULES,
  STANDARD_DUTIES,
  STANDARD_KEYS,
  PERSONAL_DATA_VALUES,
  PERSONAL_DATA_LABELS,
  SIGNIFICANT_VALUES,
  SIGNIFICANT_LABELS,
  OUTCOMES,
  OUTCOME_LABELS,
  nis2Applies,
  hasInsurance,
  applicability,
  triggerState,
  effectiveDuties,
  dutyClock,
  dutyMatrix,
  deadlineTextOf,
  profileSummary,
  addMonthUtc,
  fmtRemaining,
  HOUR_MS,
};
