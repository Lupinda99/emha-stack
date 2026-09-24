// DMARC-Sammelberichte über Microsoft 365 (Ausbau-Playbook 2026-09-24, Paket L, Teil 2): dieselbe
// Schnittstelle wie beim bestehenden IMAP-Weg (lib/dmarc.js unterscheidet die Quelle nicht), aber
// über Graph — Ordner per Anzeigename gesucht (lib/graph.js' `folderSegment`), Nachrichten daraus
// abgeholt und als gelesen markiert.
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-dmarc-m365-");
const { getDb } = require("../lib/db");
const connector = require("../lib/connector");
const V = require("../lib/validate");
const D = require("../lib/dmarc");
const { clearTokenCache } = require("../lib/graph");

const GUID = "11111111-2222-3333-4444-555555555555";

function jwt(roles) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b({ alg: "none" })}.${b({ roles })}.sig`;
}

const XML = `<?xml version="1.0" encoding="UTF-8" ?>
<feedback>
  <report_metadata><org_name>google.com</org_name><email>noreply@google.com</email><report_id>m365-1</report_id>
    <date_range><begin>1790121600</begin><end>1790207999</end></date_range></report_metadata>
  <policy_published><domain>musterbau.example</domain><adkim>r</adkim><aspf>r</aspf><p>none</p><sp>none</sp><pct>100</pct></policy_published>
  <record><row><source_ip>203.0.113.5</source_ip><count>4</count>
    <policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row>
    <identifiers><header_from>musterbau.example</header_from></identifiers>
    <auth_results><dkim><domain>musterbau.example</domain><result>pass</result></dkim></auth_results></record>
</feedback>`;

// Attrappe für login.microsoftonline.com + graph.microsoft.com, inklusive Ordnersuche
// (`/mailFolders?$filter=displayName eq '<Name>'`) — der Teil, der über graph.test.js hinausgeht.
// Der Mailrumpf selbst ist beliebig (`RAW_MARKER`) — was daraus an Berichten wird, ist Sache von
// lib/dmarc.js' eigener XML-/Anhang-Logik (siehe dmarc.test.js) und wird hier per `parse`-Attrappe
// übersprungen, damit dieser Test bei der Graph-Anbindung bleibt, nicht bei MIME-Feinheiten.
const RAW_MARKER = Buffer.from("roh");
function fakeGraph({ roles = ["Mail.Send", "Mail.ReadWrite"], folders = { DMARC: "folder-id-dmarc" } } = {}) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith("https://login.microsoftonline.com/")) return json(200, { access_token: jwt(roles), expires_in: 3599 });
    if (url.includes("/mailFolders?")) {
      const m = decodeURIComponent(url).match(/displayName eq '([^']*)'/);
      const name = m ? m[1] : "";
      const id = folders[name];
      return json(200, { value: id ? [{ id }] : [] });
    }
    if (url.includes(`/mailFolders/${encodeURIComponent(folders.DMARC)}/messages`)) {
      return json(200, { value: [{ id: "rep1" }] });
    }
    // verify({inbound:true}) fragt IMMER den literalen Posteingang ab (Berechtigungsnachweis), auch
    // wenn nur der DMARC-Ordner eingerichtet ist — nicht mit der Ordnersuche verwechseln.
    if (url.includes("/mailFolders/inbox?")) return json(200, { totalItemCount: 3, unreadItemCount: 1 });
    if (url.endsWith("/$value")) return new Response(RAW_MARKER, { status: 200 });
    if (opts.method === "PATCH") return json(200, { isRead: true });
    return json(404, { error: { code: "NotFound", message: "?" } });
  };
  return { fetch, calls };
}
// Reicht den Bericht unabhängig vom rohen Mailinhalt durch — die eigentliche XML-/Anhang-Auspack-
// Logik ist bereits in dmarc.test.js abgedeckt.
async function fakeParse() {
  return { attachments: [{ filename: "google.com!musterbau.example!1.xml", contentType: "application/xml", content: Buffer.from(XML) }] };
}

beforeEach(() => clearTokenCache());

function saveM365(db, extra = {}) {
  const v = V.validateMailConfig({ kind: "m365", m365: { tenantId: GUID, clientId: GUID, mailbox: "service@firma.de", clientSecret: "geheim-123", ...extra } });
  assert.deepEqual(v.errors, undefined, JSON.stringify(v.errors));
  connector.saveConfig(db, v.value, "test");
  return v.value;
}

test("validateMailConfig: dmarcFolder darf nicht 'inbox' sein (kollidiert mit dem Service-Desk-Eingang)", () => {
  const r = V.validateMailConfig({ kind: "m365", m365: { tenantId: GUID, clientId: GUID, mailbox: "service@firma.de", clientSecret: "x", dmarcFolder: "Inbox" } });
  assert.ok(r.errors && r.errors["m365.dmarcFolder"]);
});

test("dmarcSource: null ohne dmarcFolder, auch wenn M365 sonst voll eingerichtet ist", () => {
  const db = getDb();
  saveM365(db);
  assert.equal(connector.dmarcSource(db, {}), null);
});

test("dmarcSource + pollOnce: Ordner per Name gefunden, Bericht ausgepackt und gespeichert, Mail als gelesen markiert", async () => {
  const db = getDb();
  saveM365(db, { dmarcFolder: "DMARC" });
  const f = fakeGraph();
  const result = await D.pollOnce(db, { deps: { fetch: f.fetch }, parse: fakeParse });
  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.equal(result.mails, 1);
  assert.equal(result.reports, 1);
  assert.equal(result.added, 1);
  const list = D.listReports(db, { after: 0 });
  assert.equal(list.length, 1);
  assert.equal(list[0].domain, "musterbau.example");
  // Ordnersuche tatsächlich nach dem gepflegten Namen, nicht nach "inbox".
  const folderSearch = f.calls.find((c) => c.url.includes("/mailFolders?"));
  assert.match(decodeURIComponent(folderSearch.url), /displayName eq 'DMARC'/);
  const listCall = f.calls.find((c) => c.url.includes("/messages?"));
  assert.match(listCall.url, /mailFolders\/folder-id-dmarc\/messages/);
  const patch = f.calls.find((c) => c.opts.method === "PATCH");
  assert.ok(patch, "Mail wird als gelesen markiert");
});

test("dmarcSource + pollOnce: unbekannter Ordnername meldet sich klar statt eine falsche Quelle zu lesen", async () => {
  const db = getDb();
  saveM365(db, { dmarcFolder: "GibtEsNicht" });
  const f = fakeGraph(); // kennt nur "DMARC"
  const result = await D.pollOnce(db, { deps: { fetch: f.fetch } });
  assert.match(result.error, /GibtEsNicht.*nicht gefunden/);
  assert.equal(connector.runtimeStatus(db).lastDmarcError, result.error);
});

test("verify(): Mail.ReadWrite wird auch geprüft, wenn nur der DMARC-Ordner eingerichtet ist (kein Posteingang-Häkchen)", async () => {
  const db = getDb();
  saveM365(db, { dmarcFolder: "DMARC" }); // inbound bleibt aus
  const f = fakeGraph({ roles: ["Mail.Send"] }); // Mail.ReadWrite absichtlich NICHT erteilt
  const r = await connector.verify(db, { deps: { fetch: f.fetch } });
  assert.equal(r.ok, false);
  assert.match(r.error, /Mail\.ReadWrite/);
});

test("verify(): mit erteiltem Mail.ReadWrite meldet die Prüfung Erfolg", async () => {
  const db = getDb();
  saveM365(db, { dmarcFolder: "DMARC" });
  const f = fakeGraph({ roles: ["Mail.Send", "Mail.ReadWrite"] });
  const r = await connector.verify(db, { deps: { fetch: f.fetch } });
  assert.equal(r.ok, true, JSON.stringify(r));
});
