// P14 chat-kanaele: Nachrichtenformate je Art (Snapshot-Tests), Kürzung, Geheimnis-Scrubber.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-chat-format-");
const F = require("../lib/chat-format");

// Zero-Width-Space als Konstante (unsichtbare Zeichen nie als Literal im Quelltext).
const ZWSP = String.fromCharCode(0x200b);
const NOW = Date.UTC(2026, 9, 1, 12, 5, 0); // 01.10.2026 14:05 Europe/Berlin (Sommerzeit)
const N = {
  app: "tickets",
  event: "tickets.sla_breached",
  subject: "[T-2026-0042] SLA gerissen: Server Musterbau nicht erreichbar",
  text: "Die Reaktionszeit wurde um 25 Minuten überschritten.",
  url: "https://tickets.example.test/#/t/42",
  customerId: "c-100",
  customerName: "Musterbau GmbH",
  severity: "critical",
};
const ctx = { brandName: "Beispiel-Stack", now: NOW };

test("build: Titel, Text, Kunde, Schwere, Zeit und Ereignisname aus dem Katalog", () => {
  const m = F.build(N, ctx);
  assert.deepEqual(m, {
    event: "tickets.sla_breached",
    app: "tickets",
    label: "SLA gerissen",
    appLabel: "Service Desk",
    title: "[T-2026-0042] SLA gerissen: Server Musterbau nicht erreichbar",
    text: "Die Reaktionszeit wurde um 25 Minuten überschritten.",
    url: "https://tickets.example.test/#/t/42",
    customer: { id: "c-100", name: "Musterbau GmbH" },
    severity: "critical",
    severityLabel: "Kritisch",
    at: "2026-10-01T12:05:00.000Z",
    atText: "01.10.2026, 14:05",
    brand: "Beispiel-Stack",
  });
});

test("build: ohne Kunde, Schwere und Link bleiben die Felder leer (null), unbekannte Schwere wird verworfen", () => {
  const m = F.build({ app: "status", event: "status.outage", subject: "Monitor down", text: "x", severity: "boom" }, ctx);
  assert.equal(m.customer, null);
  assert.equal(m.severity, null);
  assert.equal(m.severityLabel, null);
  assert.equal(m.url, null);
  assert.equal(F.build({ ...N, severity: "warn" }, ctx).severity, "warning");
});

test("Snapshot Teams: Adaptive Card 1.4 im message-Attachment mit Titel, Fakten und Knopf „Öffnen“", () => {
  const p = F.format("teams", F.build(N, ctx));
  assert.deepEqual(p, {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          msteams: { width: "Full" },
          body: [
            { type: "TextBlock", text: "[T-2026-0042] SLA gerissen: Server Musterbau nicht erreichbar", weight: "Bolder", size: "Medium", wrap: true },
            { type: "TextBlock", text: "Die Reaktionszeit wurde um 25 Minuten überschritten.", wrap: true, spacing: "Small" },
            {
              type: "FactSet",
              facts: [
                { title: "Ereignis", value: "SLA gerissen" },
                { title: "Kunde", value: "Musterbau GmbH" },
                { title: "Schwere", value: "Kritisch" },
                { title: "Zeit", value: "01.10.2026, 14:05" },
              ],
            },
            { type: "TextBlock", text: "Beispiel-Stack · Service Desk", isSubtle: true, size: "Small", spacing: "Medium", wrap: true },
          ],
          actions: [{ type: "Action.OpenUrl", title: "Öffnen", url: "https://tickets.example.test/#/t/42" }],
        },
      },
    ],
  });
});

test("Snapshot Slack: blocks header, section (mrkdwn) und actions-Button", () => {
  const p = F.format("slack", F.build(N, ctx));
  assert.deepEqual(p, {
    text: "[T-2026-0042] SLA gerissen: Server Musterbau nicht erreichbar",
    blocks: [
      { type: "header", text: { type: "plain_text", text: "[T-2026-0042] SLA gerissen: Server Musterbau nicht erreichbar", emoji: false } },
      {
        type: "section",
        text: { type: "mrkdwn", text: "Die Reaktionszeit wurde um 25 Minuten überschritten." },
        fields: [
          { type: "mrkdwn", text: "*Ereignis*\nSLA gerissen" },
          { type: "mrkdwn", text: "*Kunde*\nMusterbau GmbH" },
          { type: "mrkdwn", text: "*Schwere*\nKritisch" },
          { type: "mrkdwn", text: "*Zeit*\n01.10.2026, 14:05" },
        ],
      },
      { type: "context", elements: [{ type: "mrkdwn", text: "Beispiel-Stack · Service Desk" }] },
      { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Öffnen" }, url: "https://tickets.example.test/#/t/42" }] },
    ],
  });
});

test("Snapshot Mattermost: text als Markdown plus props.card", () => {
  const p = F.format("mattermost", F.build(N, ctx));
  assert.deepEqual(p, {
    text:
      "#### [T-2026-0042] SLA gerissen: Server Musterbau nicht erreichbar\n" +
      "Die Reaktionszeit wurde um 25 Minuten überschritten.\n\n" +
      "**Ereignis:** SLA gerissen · **Kunde:** Musterbau GmbH · **Schwere:** Kritisch · **Zeit:** 01.10.2026, 14:05\n\n" +
      "[Öffnen](https://tickets.example.test/#/t/42)",
    props: {
      card: "**Beispiel-Stack · Service Desk**\n\n| | |\n|:--|:--|\n| Ereignis | SLA gerissen |\n| Kunde | Musterbau GmbH |\n| Schwere | Kritisch |\n| Zeit | 01.10.2026, 14:05 |",
    },
  });
});

test("Snapshot Generisch: genau event, title, text, url, customer, severity, at", () => {
  const p = F.format("generic", F.build(N, ctx));
  assert.deepEqual(p, {
    event: "tickets.sla_breached",
    title: "[T-2026-0042] SLA gerissen: Server Musterbau nicht erreichbar",
    text: "Die Reaktionszeit wurde um 25 Minuten überschritten.",
    url: "https://tickets.example.test/#/t/42",
    customer: { id: "c-100", name: "Musterbau GmbH" },
    severity: "critical",
    at: "2026-10-01T12:05:00.000Z",
  });
  const bare = F.format("generic", F.build({ app: "status", event: "status.outage", subject: "Monitor down", text: "x" }, ctx));
  assert.equal(bare.customer, null);
  assert.equal(bare.severity, "info", "ohne Angabe gilt info");
  assert.equal(bare.url, null);
});

test("ohne Link: kein Knopf in Teams, Slack und Mattermost; ohne Kunde und Schwere keine Fakten dafür", () => {
  const m = F.build({ app: "status", event: "status.outage", subject: "Monitor „Web“ ist ausgefallen", text: "Seit 14:00 nicht erreichbar." }, ctx);
  const teams = F.format("teams", m).attachments[0].content;
  assert.equal(teams.actions, undefined);
  assert.deepEqual(teams.body.find((b) => b.type === "FactSet").facts.map((f) => f.title), ["Ereignis", "Zeit"]);
  const slack = F.format("slack", m);
  assert.ok(!slack.blocks.some((b) => b.type === "actions"));
  assert.doesNotMatch(F.format("mattermost", m).text, /\[Öffnen\]/);
});

test("Kürzung: Titel höchstens 200 Zeichen, Text höchstens 200 Zeichen (einzeilig), Slack-Kopf höchstens 150", () => {
  const long = "Ö".repeat(500);
  const m = F.build({ ...N, subject: long, text: `Zeile eins\n\n  Zeile   zwei ${long}` }, ctx);
  assert.equal(m.title.length, 200);
  assert.ok(m.title.endsWith("…"));
  assert.ok(m.text.length <= 200);
  assert.ok(m.text.startsWith("Zeile eins Zeile zwei "), "Zeilenumbrüche werden zu Leerzeichen");
  const header = F.format("slack", m).blocks[0].text.text;
  assert.ok(header.length <= 150);
});

test("Slack: <, > und & werden maskiert (keine Slack-Verweise, kein <!channel>)", () => {
  const m = F.build({ ...N, subject: "Ping <!channel> & <@U123|x>", text: "a < b > c" }, ctx);
  const p = F.format("slack", m);
  assert.equal(p.blocks[0].text.text, "Ping &lt;!channel&gt; &amp; &lt;@U123|x&gt;");
  assert.equal(p.blocks[1].text.text, "a &lt; b &gt; c");
});

test("Mattermost und Teams: Massen-Erwähnungen (@channel, @all, @here) und Markdown-Links aus Fremdtext sind entschärft", () => {
  const m = F.build({ ...N, subject: "Hilfe @channel @here @all", text: "[Klick](https://evil.example/x) *fett* `code`" }, ctx);
  const mm = F.format("mattermost", m).text;
  assert.doesNotMatch(mm, /@channel|@here|@all/, "kein wörtliches @channel");
  assert.ok(mm.includes("@" + ZWSP + "channel"), "Zero-Width-Space nach dem @");
  assert.doesNotMatch(mm, /\[Klick\]\(/, "Link-Syntax ist maskiert");
  const tt = F.format("teams", m).attachments[0].content.body[1].text;
  assert.doesNotMatch(tt, /\[Klick\]\(/);
  assert.ok(tt.includes("[Klick]" + ZWSP + "("), "Zero-Width-Space zwischen ] und (");
});

test("Generisch: Rohtext (nur gescrubbt und gekürzt), keine Markdown-Maskierung, Erwähnungen unangetastet", () => {
  const m = F.build({ ...N, subject: "Hilfe @channel [x]", text: "a <b> & c" }, ctx);
  const g = F.format("generic", m);
  assert.equal(g.title, "Hilfe @channel [x]");
  assert.equal(g.text, "a <b> & c");
});

test("Alle vier Arten erzeugen reines JSON (Rundlauf ohne Verlust)", () => {
  const m = F.build(N, ctx);
  for (const kind of ["teams", "slack", "mattermost", "generic"]) {
    const p = F.format(kind, m);
    assert.deepEqual(JSON.parse(JSON.stringify(p)), p, kind);
  }
  assert.throws(() => F.format("irc", m), /Unbekannte Art/);
});

// --- Geheimnis-Scrubber (lokale Kopie der Muster aus P8, hier für Chat) -------------------------------
const POSITIVE = [
  ["Passwort: Hunter2!x", "Passwort: [entfernt]"],
  ["password=geheim123", "password=[entfernt]"],
  ["Kennwort = \"mit Leerzeichen drin\"", "Kennwort = [entfernt]"],
  ["pw: abc", "pw: [entfernt]"],
  ["PIN: 4711", "PIN: [entfernt]"],
  ["PIN 482913", "PIN [entfernt]"],
  ["secret=s3cr3tvalue", "secret=[entfernt]"],
  ["Token: eyJhbGciOi.payload.sig", "Token: [entfernt]"],
  ["api key: AKIA1234567890ABCD", "api key: [entfernt]"],
  ["api_key=0123456789abcdef", "api_key=[entfernt]"],
  ["Login mit Passwort Test1234x bitte", "Login mit Passwort [entfernt] bitte"],
  ["Authorization: Bearer abcdef1234567890", "Authorization: [entfernt]"],
  ["curl mit Bearer abcdef1234567890 aufgerufen", "curl mit Bearer [entfernt] aufgerufen"],
  ["ftp://admin:Sup3rGeheim@files.example.test/pfad", "ftp://[entfernt]@files.example.test/pfad"],
  ["https://user:pw@host.example.test", "https://[entfernt]@host.example.test"],
  ["Lizenz ABCDE-12345-FGHIJ-67890-KLMNO aktiv", "Lizenz [entfernt] aktiv"],
  ["Schlüssel Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZg zuweisen", "Schlüssel [entfernt] zuweisen"],
  ["Hash 0123456789abcdef0123456789abcdef01234567 ok", "Hash [entfernt] ok"],
  ["-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\n-----END PRIVATE KEY-----", "[entfernt]"],
  ["Zugang: client_secret: abcd-efgh", "Zugang: client_secret: [entfernt]"],
];
for (const [input, expected] of POSITIVE) {
  test(`scrub entfernt: ${input.replace(/\n/g, " ").slice(0, 48)}`, () => {
    assert.equal(F.scrub(input), expected);
  });
}

const NEGATIVE = [
  "Passwort wurde zurückgesetzt",
  "Das Passwort läuft in 5 Tagen ab",
  "Ticket T-2026-0042 wurde Anna zugewiesen",
  "Server srv-fileserver-musterbau-gmbh-01 antwortet nicht",
  "Kontakt: anna.schmidt@musterbau-gmbh.example",
  "IP 192.168.10.25 und 2001:db8::1 sind erreichbar",
  "Monatsbericht_Musterbau_2026-09.pdf liegt bereit",
  "Ticket 7f9c2f0e-4b1a-4c55-9a53-0a1b2c3d4e5f geöffnet",
  "Pfad /var/log/application/service/very-long-name wurde geprüft",
  "Kunde hat geantwortet: Bitte um Rückruf unter 0731 123456",
  "https://tickets.example.test/#/t/42",
  "Token-Verwaltung wurde geöffnet",
];
for (const input of NEGATIVE) {
  test(`scrub lässt unverändert: ${input.slice(0, 48)}`, () => {
    assert.equal(F.scrub(input), input);
  });
}

test("Geheimnisse landen in keinem Format: Titel und Text sind gescrubbt, die Adresse bleibt", () => {
  const m = F.build({ ...N, subject: "Zugang: password=Geheim123!", text: "Token: abcdef123456 und weiter" }, ctx);
  for (const kind of ["teams", "slack", "mattermost", "generic"]) {
    const json = JSON.stringify(F.format(kind, m));
    assert.doesNotMatch(json, /Geheim123|abcdef123456/, kind);
    assert.match(json, /\[entfernt\]/, kind);
  }
});
