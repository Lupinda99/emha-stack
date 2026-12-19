// 3CX-Anbindung (V20, „Server Side CRM“-Vorlage): Kontaktsuche per Rufnummer, Kontaktanlage aus
// dem 3CX-Client und Anruf-Journal. 3CX ruft diese Endpunkte SERVERSEITIG auf (kein Browser, kein
// Authentik-Login) — geschützt durch einen eigenen API-Schlüssel je 3CX-Anlage (nur der SHA-256-
// Hash liegt in der Datenbank), siehe lib/threecx-routes.js für die Routen und die Caddy-Ausnahme.
//
// Diese Datei enthält die Fachlogik ohne Express: Schlüssel, Rate-Limit, Suche, Journal, Vorlage.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");

const crypto = require("crypto");
const { normalizePhone, matchNumber } = require("./phone");

const KEY_PREFIX = "tcx_";
const JOURNAL_MODES = ["append", "append_only", "new", "off"];
const UNKNOWN_MODES = ["log", "ticket"];
const CALL_TYPES = ["Inbound", "Outbound", "Missed", "Notanswered"];
const CLOSED = ["geloest", "geschlossen"];

// --- Schlüssel ------------------------------------------------------------------------------------
function newApiKey() {
  return KEY_PREFIX + crypto.randomBytes(32).toString("base64url");
}
// 256 Bit Zufall: ein schneller Hash genügt (kein Wörterbuch-Angriff möglich); der Vergleich läuft
// über den eindeutigen Index auf dem Hash, nie über den Klartext.
function hashKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex");
}
function keyHint(key) {
  return `${key.slice(0, KEY_PREFIX.length + 4)}…${key.slice(-3)}`;
}

// --- Rate-Limit (Festfenster, im Speicher) ----------------------------------------------------------
function createLimiter({ max, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return {
    // true = erlaubt, false = Grenze überschritten
    hit(key) {
      const t = now();
      let e = hits.get(key);
      if (!e || e.resetAt <= t) {
        e = { count: 0, resetAt: t + windowMs };
        hits.set(key, e);
        if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
      }
      e.count += 1;
      return e.count <= max;
    },
  };
}

// --- kleine Helfer ----------------------------------------------------------------------------------
function splitName(full) {
  const s = String(full || "").trim().replace(/\s+/g, " ");
  const i = s.lastIndexOf(" ");
  return i === -1 ? { firstName: "", lastName: s } : { firstName: s.slice(0, i), lastName: s.slice(i + 1) };
}
function fmtDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}
const clip = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
const isMobile = (e164) => /^\+49(15|16|17)/.test(e164 || "");

function xmlAttr(v) {
  return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// --- Vorlage ----------------------------------------------------------------------------------------
// Die fertige CRM-Vorlage für 3CX (Admin-Konsole → Integrationen → CRM → Hinzufügen → Vorlage
// importieren). Die Adresse kommt aus der Umgebung (PUBLIC_BASE_URL, abgeleitet aus DOMAIN), nie fest.
// Der API-Schlüssel steckt NICHT in der Datei, sondern wird in 3CX eingetragen.
function buildTemplateXml({ baseUrl, brand = "Service Desk" }) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  const api = `${base}/api/public/3cx`;
  const q = (s) => xmlAttr(s);
  const header = `<Headers>
          <Value Key="X-Api-Key">[ApiKey]</Value>
        </Headers>`;
  const numberArg = "[[Number].Replace(&quot;+&quot;,&quot;%2B&quot;)]";
  const contactMapping = `
      <Rules>
        <Rule Type="Any" Ethalon="">contacts</Rule>
      </Rules>
      <Variables>
        <Variable Name="ContactId" LookupValue="" Path="contacts.id"><Filter /></Variable>
        <Variable Name="FirstName" LookupValue="" Path="contacts.firstName"><Filter /></Variable>
        <Variable Name="LastName" LookupValue="" Path="contacts.lastName"><Filter /></Variable>
        <Variable Name="CompanyName" LookupValue="" Path="contacts.company"><Filter /></Variable>
        <Variable Name="Email" LookupValue="" Path="contacts.email"><Filter /></Variable>
        <Variable Name="PhoneBusiness" LookupValue="" Path="contacts.phoneBusiness"><Filter /></Variable>
        <Variable Name="PhoneMobile" LookupValue="" Path="contacts.phoneMobile"><Filter /></Variable>
        <Variable Name="PhoneOther" LookupValue="" Path="contacts.phoneOther"><Filter /></Variable>
        <Variable Name="ContactUrl" LookupValue="" Path="contacts.url"><Filter /></Variable>
      </Variables>
      <Outputs AllowEmpty="false">
        <Output Type="ContactUrl" Passes="1" Value="[ContactUrl]" />
        <Output Type="FirstName" Passes="1" Value="[FirstName]" />
        <Output Type="LastName" Passes="1" Value="[LastName]" />
        <Output Type="CompanyName" Passes="1" Value="[CompanyName]" />
        <Output Type="Email" Passes="1" Value="[Email]" />
        <Output Type="PhoneBusiness" Passes="1" Value="[PhoneBusiness]" />
        <Output Type="PhoneMobile" Passes="1" Value="[PhoneMobile]" />
        <Output Type="PhoneOther" Passes="1" Value="[PhoneOther]" />
        <Output Type="EntityId" Passes="1" Value="[ContactId]" />
        <Output Type="EntityType" Passes="0" Value="Contact" />
      </Outputs>`;
  return `<?xml version="1.0" encoding="utf-8"?>
<!--
  ${q(brand)} — CRM-Vorlage für 3CX V20 (Server Side CRM), erzeugt vom Service Desk.
  Import: 3CX Admin-Konsole → Integrationen → CRM → Hinzufügen → Vorlage importieren.
  Der API-Schlüssel steht nicht in dieser Datei; er wird in 3CX im Feld „API-Schlüssel“ eingetragen.
  Nach dem Import den 3CX-Dienst neu laden bzw. die Integration mit „Test“ prüfen.
-->
<Crm xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" Country="Global" Name="${q(brand)} Service Desk" Version="1" SupportsEmojis="true">
  <Number Prefix="AsIs" MaxLength="" />
  <Connection MaxConcurrentRequests="4" />
  <Parameters>
    <Parameter Name="ApiKey" Type="Password" Parent="" Editor="String" Title="API-Schlüssel:" Default="" />
    <Parameter Name="ReportCallEnabled" Type="Boolean" Parent="" Editor="String" Title="Anrufe im Service Desk protokollieren" Default="True" />
  </Parameters>
  <Authentication Type="No" />
  <Scenarios>
    <!-- Kontaktsuche per Rufnummer beim Klingeln -->
    <Scenario Id="" Type="REST" EntityId="Contact" EntityOrder="">
      <Request SkipIf="" Url="${api}/contact?number=${numberArg}" MessagePasses="0" Message="" RequestContentType="" RequestEncoding="UrlEncoded" RequestType="Get" ResponseType="Json">
        ${header}
      </Request>${contactMapping}
    </Scenario>
    <!-- Kontakt aus dem 3CX-Client anlegen (nur wenn in der Anlage im Service Desk erlaubt) -->
    <Scenario Id="CreateContactRecordFromClient" Type="REST" EntityId="Contact" EntityOrder="">
      <Request SkipIf="" Url="${api}/contact" MessagePasses="0" Message="" RequestContentType="" RequestEncoding="Json" RequestType="Post" ResponseType="Json">
        ${header}
        <PostValues>
          <Value Key="firstName" Passes="1" Type="String">[FirstName]</Value>
          <Value Key="lastName" Passes="1" Type="String">[LastName]</Value>
          <Value Key="company" Passes="1" Type="String">[Company]</Value>
          <Value Key="email" Passes="1" Type="String">[Email]</Value>
          <Value Key="number" Passes="1" Type="String">[Number]</Value>
        </PostValues>
      </Request>${contactMapping}
    </Scenario>
    <!-- Anruf-Journal: läuft, wenn ein Gespräch endet -->
    <Scenario Id="ReportCall" Type="REST" EntityId="" EntityOrder="">
      <Request SkipIf="[ReportCallEnabled]!=True" Url="${api}/journal" MessagePasses="0" Message="" RequestContentType="" RequestEncoding="Json" RequestType="Post" ResponseType="Json">
        ${header}
        <PostValues>
          <Value Key="callType" Passes="1" Type="String">[CallType]</Value>
          <Value Key="number" Passes="1" Type="String">[Number]</Value>
          <Value Key="name" Passes="1" Type="String">[Name]</Value>
          <Value Key="entityId" Passes="1" Type="String">[EntityId]</Value>
          <Value Key="agent" Passes="1" Type="String">[Agent]</Value>
          <Value Key="agentName" Passes="1" Type="String">[AgentFirstName] [AgentLastName]</Value>
          <Value Key="agentEmail" Passes="1" Type="String">[AgentEmail]</Value>
          <Value Key="durationSeconds" Passes="1" Type="Integer">[[[DurationTimespan].get_TotalSeconds()].ToString("F0")]</Value>
          <Value Key="startedAt" Passes="1" Type="Integer">[CallStartTimeUTCMillis]</Value>
        </PostValues>
      </Request>
    </Scenario>
  </Scenarios>
</Crm>
`;
}

// --- Fachlogik --------------------------------------------------------------------------------------
// deps: db, sync (listContacts), createTicket({value,source,actor,now}), addEvent, baseUrl, customersUrl,
//       fetchImpl (optional), customersBase, now()
function createThreecx(deps) {
  const { db, sync, createTicket, addEvent, baseUrl } = deps;
  const now = deps.now || (() => Date.now());
  const rate = createLimiter({ max: deps.rateMax || 240, windowMs: 60000, now });
  const failRate = createLimiter({ max: deps.failMax || 10, windowMs: 60000, now });
  const customersUrl = String(deps.customersUrl || "").replace(/\/+$/, "");

  const q = {
    byHash: db.prepare("SELECT * FROM threecx_systems WHERE key_hash = ?"),
    byId: db.prepare("SELECT * FROM threecx_systems WHERE id = ?"),
    customer: db.prepare("SELECT * FROM customers WHERE id = ?"),
    customerByCentral: db.prepare("SELECT * FROM customers WHERE central_id = ?"),
    customerByName: db.prepare("SELECT * FROM customers WHERE lower(name) = lower(?) AND COALESCE(active, 1) = 1"),
    userByEmail: db.prepare("SELECT username FROM users_seen WHERE lower(email) = lower(?)"),
  };

  // ---- Authentifizierung ----
  // Ergebnis: { system } oder { status, error }. Fehlversuche je IP begrenzt, damit sich der
  // Schlüsselraum nicht abklopfen lässt; die Antwort verrät nie, ob ein Schlüssel „fast“ stimmte.
  function authenticate({ key, ip }) {
    const who = ip || "unbekannt";
    const given = String(key || "").trim();
    const system = given.startsWith(KEY_PREFIX) && given.length < 200 ? q.byHash.get(hashKey(given)) : null;
    if (!system || !system.active) {
      if (!failRate.hit(who)) return { status: 429, error: "Zu viele Anfragen" };
      return { status: 401, error: "Ungültiger API-Schlüssel" };
    }
    if (!rate.hit(`s${system.id}`)) return { status: 429, error: "Zu viele Anfragen" };
    db.prepare("UPDATE threecx_systems SET last_seen_at = ? WHERE id = ?").run(now(), system.id);
    return { system };
  }

  // ---- Kontaktbestand (Sync-Zwischenspeicher aus dem Kundenstamm) ----
  function allContacts() {
    const out = [];
    const customers = db.prepare("SELECT * FROM customers WHERE central_id IS NOT NULL AND COALESCE(active, 1) = 1").all();
    for (const c of customers) {
      for (const k of sync.listContacts(c.central_id)) if (k && !k.deletedAt) out.push({ contact: k, customer: c });
    }
    return out;
  }

  function openTicketCount(where, arg) {
    return db.prepare(`SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND ${where} AND status NOT IN ('geloest','geschlossen')`).get(arg).n;
  }

  function describe({ contact, customer }, quality, query) {
    const n = normalizePhone(contact.phone);
    const m = normalizePhone(contact.mobile);
    const name = splitName(contact.name);
    const centralId = String(contact.id);
    return {
      id: centralId,
      name: contact.name,
      firstName: name.firstName,
      lastName: name.lastName,
      role: contact.role || null,
      company: customer.name,
      email: contact.email || null,
      phone: contact.phone || null,
      mobile: contact.mobile || null,
      phoneBusiness: n.e164 || contact.phone || "",
      phoneMobile: m.e164 || contact.mobile || "",
      // Bei einer Nebenstellen-Zuordnung steht die Anrufernummer selbst in keinem Feld — 3CX verlangt
      // sie aber in einem, sonst verwirft es den Treffer.
      phoneOther: quality === "durchwahl" && query && query.e164 ? query.e164 : "",
      quality,
      url: `${String(baseUrl).replace(/\/+$/, "")}/anrufer?contact=${encodeURIComponent(centralId)}`,
      customerId: customer.id,
      customerCentralId: customer.central_id,
      customerName: customer.name,
      customerUrl: customersUrl && customer.central_id ? `${customersUrl}/#/kunden/${customer.central_id}` : null,
      openTicketsContact: openTicketCount("contact_central_id = ?", centralId),
      openTicketsCustomer: openTicketCount("customer_id = ?", customer.id),
    };
  }

  // Alle Kontakte, die zur Nummer passen. Beste Trefferqualität zuerst.
  function lookup(number) {
    const query = normalizePhone(number);
    if (!query.valid) return { query, contacts: [] };
    const all = allContacts();
    const candidates = [];
    all.forEach((entry, i) => {
      if (entry.contact.phone) candidates.push({ ref: i, number: entry.contact.phone });
      if (entry.contact.mobile) candidates.push({ ref: i, number: entry.contact.mobile });
    });
    const hits = matchNumber(number, candidates);
    return { query, contacts: hits.map((h) => describe(all[h.ref], h.quality, query)) };
  }

  function contactById(centralId) {
    const id = String(centralId || "");
    if (!id) return null;
    return allContacts().find((e) => String(e.contact.id) === id) || null;
  }

  // ---- Kontakt aus 3CX anlegen ----
  async function createContact(system, body) {
    if (!system.create_contacts) return { status: 403, error: "Kontaktanlage aus 3CX ist für diese Anlage nicht erlaubt" };
    const b = body || {};
    const first = clip(b.firstName, 100);
    const last = clip(b.lastName, 100);
    const name = [first, last].filter(Boolean).join(" ");
    const num = normalizePhone(b.number);
    if (!name) return { status: 400, error: "Name erforderlich" };
    if (!num.valid || !num.e164) return { status: 400, error: "Rufnummer erforderlich" };
    const known = lookup(b.number).contacts.find((c) => c.quality === "exakt");
    if (known) return { status: 200, contacts: [known], created: false };
    const company = clip(b.company, 200);
    let customer = company ? q.customerByName.get(company) : null;
    if (!customer && system.default_customer_id) customer = q.customer.get(system.default_customer_id);
    if (!customer || !customer.central_id) return { status: 422, error: "Kein Kunde für den neuen Kontakt (Standardkunde der Anlage fehlt)" };
    const payload = { name, ...(isMobile(num.e164) ? { mobile: num.e164 } : { phone: num.e164 }) };
    const email = clip(b.email, 254);
    if (email) payload.email = email;
    const doFetch = deps.fetchImpl || ((...a) => globalThis.fetch(...a));
    let res;
    try {
      res = await serviceFetch("customers", `${String(deps.customersBase || "http://customers:3000").replace(/\/+$/, "")}/api/internal/customers/${encodeURIComponent(customer.central_id)}/contacts`, {
        fetch: doFetch,
        iss: "tickets",
        method: "POST",
        headers: { "content-type": "application/json", "X-Actor": "3cx" },
        body: JSON.stringify(payload),
      });
    } catch {
      return { status: 502, error: "Kundenstamm nicht erreichbar" };
    }
    if (!res.ok) return { status: 502, error: "Kundenstamm hat den Kontakt abgelehnt" };
    try { await sync.pull(); } catch { /* der nächste Abgleich holt ihn nach */ }
    const found = lookup(num.e164).contacts.find((c) => c.quality === "exakt");
    return { status: 201, contacts: found ? [found] : [], created: true };
  }

  // ---- Journal ----
  function journalText({ direction, callType, number, name, seconds, extension, agentName }) {
    const who = name ? `${name} (${number})` : number;
    const agent = extension ? `Nebenstelle ${extension}${agentName ? ` (${agentName})` : ""}` : agentName || "";
    if (callType === "Missed") return `Verpasster Anruf von ${who}${agent ? ` · ${agent}` : ""}`;
    if (callType === "Notanswered") return `Ausgehender Anruf an ${who} nicht angenommen${agent ? ` · ${agent}` : ""}`;
    const head = direction === "ausgehend" ? `Ausgehender Anruf an ${who}` : `Eingehender Anruf von ${who}`;
    return `${head} · Dauer ${fmtDuration(seconds)}${agent ? ` · ${agent}` : ""}`;
  }

  // Anruf zuordnen und protokollieren. Ergebnis: { status, ok, action, ticketId, callId } — `action`:
  //   angehaengt | neues-ticket | nur-journal | dublette | ignoriert
  function journal(system, body) {
    const b = body || {};
    const callType = CALL_TYPES.includes(b.callType) ? b.callType : null;
    if (!callType) return { status: 400, error: "callType ungültig" };
    const num = normalizePhone(b.number);
    const numberRaw = clip(b.number, 60);
    if (!numberRaw) return { status: 400, error: "number erforderlich" };
    const seconds = Math.max(0, Math.min(86400, Math.round(Number(b.durationSeconds) || 0)));
    // Ohne Beginn greift die Dublettenprüfung nie (jeder Bericht wäre "neu"); die Vorlage sendet ihn immer.
    if (!(Number(b.startedAt) > 0)) return { status: 400, error: "startedAt erforderlich" };
    const startedAt = Math.round(Number(b.startedAt));
    const extension = clip(b.agent, 20);
    const direction = callType === "Outbound" || callType === "Notanswered" ? "ausgehend" : "eingehend";
    if (system.journal_mode === "off") return { status: 200, ok: true, action: "ignoriert" };

    const dedupe = crypto.createHash("sha256").update([system.id, startedAt, num.digits || numberRaw, extension, callType].join("|")).digest("hex");
    const dup = db.prepare("SELECT id, ticket_id FROM phone_calls WHERE dedupe_key = ?").get(dedupe);
    if (dup) return { status: 200, ok: true, action: "dublette", ticketId: dup.ticket_id, callId: dup.id };

    // Zuordnung: erst die Kontakt-ID, die 3CX aus der Suche mitschickt, sonst die Nummer selbst.
    let entry = contactById(b.entityId);
    if (!entry) {
      const found = num.valid ? lookup(numberRaw).contacts : [];
      if (found.length) {
        const best = found.filter((c) => c.quality === found[0].quality);
        if (new Set(best.map((c) => c.id)).size === 1) entry = contactById(best[0].id);
      }
    }
    const contact = entry ? entry.contact : null;
    const customer = entry ? entry.customer : null;
    const name = contact ? contact.name : clip(b.name, 200);
    const agentName = clip(b.agentName, 120);
    const agentUser = b.agentEmail ? (q.userByEmail.get(clip(b.agentEmail, 254)) || {}).username || null : null;
    const answered = callType === "Inbound" || callType === "Outbound";
    const suggested = answered && seconds > 0 ? Math.min(480, Math.max(1, Math.ceil(seconds / 60))) : null;
    const text = journalText({ direction, callType, number: num.e164 || numberRaw, name, seconds, extension, agentName });
    const t = now();

    const answered0 = !(callType === "Missed" || callType === "Notanswered");
    // Verpasste Anrufe unbekannter Nummern nur protokollieren: sonst füllen Werbe-/Robocalls die Ticketliste.
    const wantsTicket = answered0 ? true : !!system.journal_missed && !!customer;
    let ticketId = null;
    let action = "nur-journal";

    const result = db.transaction(() => {
      if (wantsTicket && system.journal_mode !== "off" && (customer || system.journal_unknown === "ticket")) {
        if (customer && (system.journal_mode === "append" || system.journal_mode === "append_only")) {
          const open = db
            .prepare("SELECT id FROM tickets WHERE deleted_at IS NULL AND contact_central_id = ? AND status NOT IN ('geloest','geschlossen') ORDER BY updated_at DESC, id DESC LIMIT 1")
            .get(String(contact.id));
          if (open) {
            ticketId = open.id;
            action = "angehaengt";
          }
        }
        if (!customer) {
          // Unbekannter Anrufer: an das offene Telefon-Ticket derselben Nummer anhängen, nie ein zweites anlegen.
          const key = num.e164 || numberRaw;
          const open = db
            .prepare(
              `SELECT p.ticket_id AS id FROM phone_calls p JOIN tickets t ON t.id = p.ticket_id AND t.deleted_at IS NULL
                WHERE COALESCE(p.number_e164, p.number_raw) = ? AND p.customer_id IS NULL AND t.status NOT IN ('geloest','geschlossen')
                ORDER BY p.started_at DESC, p.id DESC LIMIT 1`
            )
            .get(key);
          if (open) {
            ticketId = open.id;
            action = "angehaengt";
          }
        }
        if (!ticketId && system.journal_mode !== "append_only") {
          const target = customer || { id: deps.unassignedCustomerId() };
          const created = createTicket({
            value: {
              customerId: target.id,
              contractId: null,
              title: clip(`${direction === "ausgehend" ? "Anruf an" : "Anruf von"} ${name || num.e164 || numberRaw}`, 200),
              description: text,
              priority: "normal",
              category: null,
              assignee: agentUser,
              teamId: null,
              reporterName: name || null,
              reporterEmail: contact && contact.email ? contact.email : null,
              contactCentralId: contact ? String(contact.id) : null,
              dueAt: null,
              tagIds: [],
              templateId: null,
            },
            source: "telefon",
            actor: null,
            now: t,
          });
          if (created.error) throw new Error(created.error);
          ticketId = created.ticket.id;
          action = "neues-ticket";
        }
      }
      const info = db
        .prepare(
          `INSERT INTO phone_calls (system_id, dedupe_key, direction, call_type, number_raw, number_e164, contact_central_id, contact_name, customer_id,
             ticket_id, extension, agent_username, agent_name, duration_s, started_at, suggested_minutes, result, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(system.id, dedupe, direction, callType, numberRaw, num.e164, contact ? String(contact.id) : null, name || null, customer ? customer.id : null,
          ticketId, extension || null, agentUser, agentName || null, seconds, startedAt, suggested, action, t);
      const callId = Number(info.lastInsertRowid);
      if (ticketId) {
        // Ein neu angelegtes Ticket trägt den Anruf schon in der Beschreibung; nur ein angehängter
        // Anruf bekommt zusätzlich einen internen Kommentar.
        if (action === "angehaengt") {
          db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 1, ?)").run(ticketId, "3cx", text, t);
        }
        addEvent(ticketId, agentUser || "3cx", "call", {
          callId, richtung: direction, art: callType, dauerSekunden: seconds, nummer: num.e164 || numberRaw, nebenstelle: extension || null, vorschlagMinuten: suggested,
        }, t);
        db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(t, ticketId);
      }
      return { callId };
    })();
    // Neues Ticket eines unbekannten Anrufers: Zuständige/Gruppe intern benachrichtigen (wie bei Mail-Tickets), keine Mail an den Anrufer.
    return { status: 200, ok: true, action, ticketId, callId: result.callId, suggestedMinutes: suggested, announce: action === "neues-ticket" && !customer };
  }

  // ---- Verwaltung der Anlagen ----
  function toPublic(r) {
    return {
      id: r.id, name: r.name, keyHint: r.key_hint, journalMode: r.journal_mode, journalMissed: !!r.journal_missed, journalUnknown: r.journal_unknown,
      createContacts: !!r.create_contacts, defaultCustomerId: r.default_customer_id, active: !!r.active, demo: !!r.demo,
      lastSeenAt: r.last_seen_at, createdAt: r.created_at,
      callCount: db.prepare("SELECT COUNT(*) AS n FROM phone_calls WHERE system_id = ?").get(r.id).n,
    };
  }
  function validateSettings(b, { existing = null } = {}) {
    const out = {};
    if (!existing || b.name !== undefined) {
      const name = clip(b.name, 80);
      if (!name) return { error: "Name: erforderlich" };
      out.name = name;
    }
    if (b.journalMode !== undefined) {
      if (!JOURNAL_MODES.includes(b.journalMode)) return { error: "Anruf-Journal: unbekannte Einstellung" };
      out.journal_mode = b.journalMode;
    }
    if (b.journalUnknown !== undefined) {
      if (!UNKNOWN_MODES.includes(b.journalUnknown)) return { error: "Unbekannte Anrufer: unbekannte Einstellung" };
      out.journal_unknown = b.journalUnknown;
    }
    for (const [k, col] of [["journalMissed", "journal_missed"], ["createContacts", "create_contacts"], ["active", "active"]]) {
      if (b[k] !== undefined) out[col] = b[k] ? 1 : 0;
    }
    if (b.defaultCustomerId !== undefined) {
      if (b.defaultCustomerId === null || b.defaultCustomerId === "") out.default_customer_id = null;
      else {
        const id = Number(b.defaultCustomerId);
        if (!Number.isInteger(id) || !q.customer.get(id)) return { error: "Standardkunde nicht gefunden" };
        out.default_customer_id = id;
      }
    }
    return { value: out };
  }
  function createSystem(b, actor) {
    const v = validateSettings(b || {});
    if (v.error) return v;
    const key = newApiKey();
    const t = now();
    const s = { journal_mode: "append", journal_missed: 1, journal_unknown: "log", create_contacts: 0, default_customer_id: null, active: 1, ...v.value };
    const info = db
      .prepare(
        `INSERT INTO threecx_systems (name, key_hash, key_hint, journal_mode, journal_missed, journal_unknown, create_contacts, default_customer_id, active, demo, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(s.name, hashKey(key), keyHint(key), s.journal_mode, s.journal_missed, s.journal_unknown, s.create_contacts, s.default_customer_id, s.active, actor || null, t, t);
    return { id: Number(info.lastInsertRowid), apiKey: key };
  }
  function updateSystem(id, b) {
    const row = q.byId.get(id);
    if (!row) return { status: 404, error: "Nicht gefunden" };
    const v = validateSettings(b || {}, { existing: row });
    if (v.error) return v;
    const keys = Object.keys(v.value);
    if (keys.length) {
      db.prepare(`UPDATE threecx_systems SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => v.value[k]), now(), id);
    }
    return { ok: true };
  }
  function rotateKey(id) {
    const row = q.byId.get(id);
    if (!row) return { status: 404, error: "Nicht gefunden" };
    const key = newApiKey();
    db.prepare("UPDATE threecx_systems SET key_hash = ?, key_hint = ?, updated_at = ?, last_seen_at = NULL WHERE id = ?").run(hashKey(key), keyHint(key), now(), id);
    return { ok: true, apiKey: key };
  }
  function deleteSystem(id) {
    const row = q.byId.get(id);
    if (!row) return { status: 404, error: "Nicht gefunden" };
    db.prepare("DELETE FROM threecx_systems WHERE id = ?").run(id);
    return { ok: true };
  }
  function listSystems() {
    return db.prepare("SELECT * FROM threecx_systems ORDER BY id").all().map(toPublic);
  }
  function recentCalls(limit = 25) {
    return db
      .prepare(
        `SELECT p.*, t.number AS ticket_number, s.name AS system_name FROM phone_calls p
           LEFT JOIN tickets t ON t.id = p.ticket_id AND t.deleted_at IS NULL LEFT JOIN threecx_systems s ON s.id = p.system_id ORDER BY p.started_at DESC, p.id DESC LIMIT ?`
      )
      .all(limit)
      .map((r) => callOut(r));
  }
  function callOut(r) {
    return {
      id: r.id, direction: r.direction, callType: r.call_type, number: r.number_e164 || r.number_raw, contactName: r.contact_name, ticketId: r.ticket_id,
      ticketNumber: r.ticket_number == null ? undefined : r.ticket_number, extension: r.extension, agentName: r.agent_name, agentUsername: r.agent_username,
      seconds: r.duration_s, at: r.started_at, suggestedMinutes: r.suggested_minutes, booked: r.booked_entry_id != null, result: r.result,
      systemName: r.system_name,
    };
  }
  function callsForTicket(ticketId) {
    return db.prepare("SELECT * FROM phone_calls WHERE ticket_id = ? ORDER BY started_at DESC, id DESC LIMIT 50").all(ticketId).map(callOut);
  }

  return {
    authenticate, lookup, contactById, createContact, journal, journalText,
    createSystem, updateSystem, rotateKey, deleteSystem, listSystems, recentCalls, callsForTicket,
    openTicketCount, describe, allContacts,
  };
}

module.exports = { createThreecx, createLimiter, buildTemplateXml, newApiKey, hashKey, keyHint, fmtDuration, splitName, JOURNAL_MODES, UNKNOWN_MODES, CALL_TYPES, CLOSED };
