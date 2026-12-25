// Ops-Assistent
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const assistantForeign = require("../lib/assistant-foreign");
const rateLimit = require("../rate-limit");
const centralCustomers = require("../central-customers");
const anthropicGuard = require("../lib/anthropic-guard");
const { rebootProposal } = require("../lib/assistant-reboot");
const { scopeOf } = require("../lib/rmm-scope");

module.exports = function register(app, deps) {
  const { ASSISTANT_HANDOFF, SERVICE_READY, DEVICE_TYPES, DOMAIN, anthropic, currentUser,
    getPermissions, headerUtf8, pool, serviceAuth } = deps;

  // --- Ops assistant ---
  // The assistant only ever proposes a structured action; it never executes anything itself. The
  // widget (shared/assistant-widget.js) calls the real REST endpoint on confirm, from the user's own
  // already-authenticated browser — identical to a manual UI action, so it inherits every existing
  // validation/audit/permission path with no separate privileged code path of its own. The one thing
  // this endpoint controls (and the model never does) is which real endpoint a given action maps to.
  //
  // `risk` (Vertrag 2.4, 2026-09-22) reist mit dem Vorschlag zum Widget: `read` darf ohne
  // Rückfrage ausgeführt werden (es liest nur), `write` braucht die normale Bestätigung,
  // `critical` verlangt die ausgeschriebene Eingabe „AUSFÜHREN". Es ist eine Anzeige-Angabe —
  // entschieden wird weiterhin ausschließlich serverseitig an der echten Route.
  const ASSISTANT_ACTIONS = {
    create_connection: { method: "POST", path: () => "/api/connections", risk: "write" },
    delete_connection: { method: "DELETE", path: (p) => `/api/connections/${p.connection_id}`, risk: "write" },
    rename_device: { method: "PATCH", path: (p) => `/api/devices/${p.device_id}`, risk: "write" },
    add_device: { method: "POST", path: (p) => `/api/racks/${p.rack_id}/devices`, risk: "write" },
    // Lesende Fähigkeiten (Auftrag Punkt 5): beantworten „was hängt woran" und „wo fehlt
    // Dokumentation" über die vorhandenen, rechtegeprüften Routen — keine eigene Datenstrecke.
    device_dependencies: { method: "GET", path: (p) => `/api/general-devices/${p.device_id}/relations`, risk: "read" },
    doku_gaps: { method: "GET", path: (p) => `/api/customers/${p.customer_id}/doku-luecken`, risk: "read" },
    // Fernwartung bleibt ein VORSCHLAG: der Assistent legt den Befehl nie selbst an, das Widget
    // ruft nach ausdrücklicher Bestätigung die reguläre Route auf, und die prüft Recht +
    // Feature Flag + Dienstmodus + Mengenbremse wie bei jedem Klick in der Oberfläche.
    prepare_reboot: { method: "POST", path: (p) => `/api/agents/${p.agent_id}/commands`, risk: "critical" },
  };

  // Nachzug W4 C1/C2: Prompt-Zeile je Aktion; welche davon das Modell sieht, entscheiden die Rechte
  // des Aufrufers (allowedActions) — dieselbe Menge prüft der Server an der Antwort.
  const ACTION_PROMPTS = {
    search: "- search: query (Pflicht, string, der Suchbegriff) — LESEND, findet Kunden, Geräte, Standorte, " +
      "Zugänge und Dokumente nach Namen (\"finde …\", \"wo ist …\")\n",
    device_dependencies: "- device_dependencies: device_id (Pflicht, Zahl) — LESEND, beantwortet \"woran hängt dieses " +
      "Gerät / welche Systeme hängen daran\" aus den erfassten Verknüpfungen\n",
    doku_gaps: "- doku_gaps: customer_id (Pflicht, Zahl) — LESEND, beantwortet \"welche Dokumentation ist " +
      "unvollständig oder veraltet\"\n",
    create_connection: "- create_connection: port_a_id, port_b_id (Pflicht, Zahlen), vlan (optional, Zahl), speed (optional, string), " +
      "cable_type (optional, string), note (optional, string), trunk (optional, bool), tagged_vlans (optional, " +
      "kommagetrennter string)\n",
    delete_connection: "- delete_connection: connection_id (Pflicht, Zahl)\n",
    rename_device: "- rename_device: device_id (Pflicht, Zahl), name (Pflicht, string — der NEUE Name)\n",
    add_device: "- add_device: rack_id (Pflicht, Zahl), name (Pflicht, string), type (Pflicht, einer von: switch, patchpanel, " +
      "firewall, router, server, ups, other), height_u (Pflicht, Zahl, HE-Höhe), position_u (Pflicht, Zahl, Position " +
      "von oben gezählt — nenne der Nutzer keine, wähle aus den unten pro Schrank aufgeführten 'freien Positionen' " +
      "einen Bereich, der mindestens height_u HE groß ist, und setze position_u auf dessen Anfang), " +
      "port_count (optional, Zahl, Standard 0), " +
      "sfp_port_count (optional, Zahl, Standard 0), poe (optional, bool)\n",
    prepare_reboot: "- prepare_reboot: agent_id (Pflicht, Zahl), type (Pflicht, REBOOT oder RESTART_SERVICE), " +
      "service (Pflicht NUR bei RESTART_SERVICE, string) — bereitet den Befehl VOR; ausgeführt " +
      "wird er erst nach ausdrücklicher Bestätigung durch den Menschen\n",
  };
  const READ_ONLY_MESSAGE = "Du darfst hier nur lesen.";
  const WRITE_ACTIONS = ["create_connection", "delete_connection", "rename_device", "add_device"];
  function allowedActions(perms) {
    const set = new Set(["search", "device_dependencies", "doku_gaps"]);
    if (perms && perms.canWrite) WRITE_ACTIONS.forEach((k) => set.add(k));
    if (perms && perms.set && perms.set.has("rmm.command.reboot")) set.add("prepare_reboot");
    return set;
  }
  // Nachzug W4 C3: zentrale Kennung des Kopf-Kunden aus dem Widget (context.customer: Zeichenkette oder,
  // von älteren Widgets, { id }). Nur die Form einer UUID zählt; aufgelöst wird im Kreis des Aufrufers.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function headerCustomerId(context) {
    const raw = context && typeof context === "object" ? context.customer : null;
    const id = typeof raw === "string" ? raw : raw && typeof raw === "object" && typeof raw.id === "string" ? raw.id : "";
    return UUID_RE.test(id) ? id : null;
  }
  // Treffer der globalen Suche als lesende Antwort: höchstens 10, nur Links innerhalb dieser App.
  const SEARCH_MAX_HITS = 10;
  function searchAnswer(query, hits) {
    const list = (Array.isArray(hits) ? hits : [])
      .filter((h) => h && typeof h.link === "string" && h.link.startsWith("/") && !h.link.startsWith("//"))
      .slice(0, SEARCH_MAX_HITS)
      .map((h) => ({ type: String(h.type || ""), label: String(h.label || ""), customerName: String(h.customerName || ""), link: h.link }));
    return {
      understood: true,
      source: "search",
      description: list.length ? `Treffer für „${query}“:` : `Keine Treffer für „${query}“.`,
      results: list,
    };
  }

  // Vertrag 2.4: ohne Profil zeigt das Widget einen generischen Text. doku hat eins — mit
  // Beispielen, die zu dieser App passen, und einer ehrlichen Risikoangabe je Fähigkeit.
  app.get("/api/assistant/profile", (req, res) => {
    const perms = getPermissions(req);
    const capabilities = [
      { key: "search", label: "Geräte, Standorte und Dokumente finden", risk: "read" },
      { key: "device_dependencies", label: "Abhängigkeiten eines Geräts erklären", risk: "read" },
      { key: "doku_gaps", label: "Lücken in der Dokumentation eines Kunden benennen", risk: "read" },
      { key: "knowledge", label: "Fragen aus der Wissensdatenbank beantworten", risk: "read" },
    ];
    if (perms.canWrite) {
      capabilities.push(
        { key: "add_device", label: "Gerät in einem Schrank anlegen", risk: "write" },
        { key: "create_connection", label: "Verbindung zwischen zwei Ports vorschlagen", risk: "write" },
        { key: "rename_device", label: "Gerät umbenennen", risk: "write" }
      );
    }
    const mayReboot = perms.set.has("rmm.command.reboot");
    if (mayReboot) {
      capabilities.push({ key: "prepare_reboot", label: "Neustart eines Geräts vorbereiten (nur Vorschlag)", risk: "critical" });
    }
    // Nachzug W4 C2/C4: Lesende bekommen weder Schreib-Fähigkeiten noch ein Beispiel, das danach
    // abgelehnt würde; die Einleitung ist kurz und nennt Änderungen nur, wenn es welche gibt.
    const mayChange = perms.canWrite || mayReboot;
    res.json({
      title: "Dokumentations-Assistent",
      intro: "Frag nach Geräten, Standorten oder Lücken in der Doku." +
        (mayChange ? " Änderungen schlage ich nur vor — du bestätigst." : ""),
      placeholder: mayChange ? "Was möchtest du wissen oder vorbereiten?" : "Was möchtest du wissen?",
      examples: [
        "Finde das Gerät sw-core-01",
        "Erkläre die Abhängigkeiten von <Server>",
        "Welche Dokumentation von <Kunde> ist veraltet?",
        ...(mayReboot ? ["Bereite einen Neustart von <Gerät> vor"] : []),
        "Welche Systeme hängen an <Switch>?",
        "Öffne die Etikettenerstellung für <Gerät>",
      ],
      capabilities,
    });
  });

  // Lesende Auskunft „wo fehlt Dokumentation" (Fähigkeit doku_gaps oben, und die Grundlage für die
  // Risiko-Zeile in der Kundenübersicht). Reine Zählungen über vorhandene Tabellen — kein Feldwert,
  // kein Geheimnis, keine neue Datenstrecke.
  app.get("/api/customers/:id/doku-luecken", async (req, res) => {
    const customerId = Number(req.params.id);
    if (!Number.isInteger(customerId)) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const { rows } = await pool.query(
      `SELECT
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1
          AND location_id IS NULL AND btrim(COALESCE(standort, '')) = '')            AS geraete_ohne_standort,
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1
          AND btrim(COALESCE(geraetetyp, '')) = '')                                  AS geraete_ohne_typ,
       (SELECT count(*)::int FROM general_devices WHERE customer_id = $1
          AND btrim(COALESCE(ip_adresse, '')) = '')                                  AS geraete_ohne_ip,
       (SELECT count(*)::int FROM access_credentials WHERE customer_id = $1
          AND rotation_interval_days IS NULL)                                        AS zugangsdaten_ohne_intervall,
       (SELECT count(*)::int FROM documents WHERE customer_id = $1 AND deleted_at IS NULL
          AND updated_at < now() - interval '365 days')                              AS dokumente_veraltet,
       (SELECT count(*)::int FROM locations WHERE customer_id = $1
          AND NOT EXISTS (SELECT 1 FROM racks r WHERE r.location_id = locations.id)) AS standorte_ohne_schrank`,
      [customerId]
    );
    const g = rows[0];
    const items = [
      { key: "geraete_ohne_standort", label: "Geräte ohne Standort", value: g.geraete_ohne_standort },
      { key: "geraete_ohne_typ", label: "Geräte ohne Gerätetyp", value: g.geraete_ohne_typ },
      { key: "geraete_ohne_ip", label: "Geräte ohne IP-Adresse", value: g.geraete_ohne_ip },
      { key: "zugangsdaten_ohne_intervall", label: "Zugangsdaten ohne Erneuerungs-Intervall", value: g.zugangsdaten_ohne_intervall },
      { key: "dokumente_veraltet", label: "Dokumente seit über einem Jahr unverändert", value: g.dokumente_veraltet },
      { key: "standorte_ohne_schrank", label: "Standorte ohne Schrank", value: g.standorte_ohne_schrank },
    ];
    res.json({ items, total: items.reduce((s, i) => s + i.value, 0) });
  });

  // --- Strict server-side validation of the model's `params` output ---
  // The model's JSON response is untrusted input, no different from a request body from an anonymous
  // client — the system prompt asking for "Zahl"/"string" is a hint to the model, not a guarantee.
  // This matters here specifically because delete_connection/rename_device/add_device interpolate a
  // param straight into a URL *path* above (e.g. `/api/connections/${p.connection_id}`): an
  // unvalidated value like "5/../../customers" would let the model redirect the browser's later
  // confirm-click fetch() to a completely different endpoint than the one described to the user (URL
  // path resolution normalizes ".." segments). Each validator below returns a fresh object containing
  // ONLY the fields it explicitly checked — any other field the model added is silently dropped, never
  // forwarded — or `null` if the params don't fit, which /api/assistant/interpret below treats as
  // "not understood" rather than building a proposal from bad data. This is defense-in-depth: the real
  // REST endpoints the widget calls on confirm (POST /api/connections, PATCH /api/devices/:id, etc.)
  // already validate their own bodies independently and remain the actual authority — this layer only
  // stops a bad value from ever reaching the path-building step or the confirmation dialog's text.
  function strictInt(v) {
    if (Number.isInteger(v)) return v;
    if (typeof v === "string" && /^-?\d+$/.test(v)) return Number(v);
    return null; // deliberately no parseInt()/Number() fallback — "5abc" or "5.5" must not silently become 5
  }
  function posInt(v, max) {
    const n = strictInt(v);
    if (n === null || n <= 0) return null;
    if (max !== undefined && n > max) return null;
    return n;
  }
  function nonNegInt(v, max, fallback) {
    if (v === undefined || v === null || v === "") return fallback;
    const n = strictInt(v);
    if (n === null || n < 0) return null;
    if (max !== undefined && n > max) return null;
    return n;
  }
  function reqString(v, maxLen) {
    if (typeof v !== "string") return null;
    const s = v.trim();
    if (!s || s.length > maxLen) return null;
    return s;
  }
  function optString(v, maxLen, fallback) {
    if (v === undefined || v === null || v === "") return fallback;
    return typeof v === "string" && v.length <= maxLen ? v : null;
  }
  function optBool(v, fallback) {
    if (v === undefined || v === null) return fallback;
    return v === true || v === false ? v : null;
  }

  const ASSISTANT_PARAM_VALIDATORS = {
    create_connection(p) {
      const port_a_id = posInt(p.port_a_id);
      const port_b_id = posInt(p.port_b_id);
      const vlan = nonNegInt(p.vlan, 4094, "");
      const speed = optString(p.speed, 20, "");
      const cable_type = optString(p.cable_type, 40, "");
      const note = optString(p.note, 500, "");
      const trunk = optBool(p.trunk, false);
      const tagged_vlans = optString(p.tagged_vlans, 200, "");
      if ([port_a_id, port_b_id, vlan, speed, cable_type, note, trunk, tagged_vlans].some((v) => v === null)) return null;
      return { port_a_id, port_b_id, vlan, speed, cable_type, note, trunk, tagged_vlans };
    },
    delete_connection(p) {
      const connection_id = posInt(p.connection_id);
      return connection_id === null ? null : { connection_id };
    },
    rename_device(p) {
      const device_id = posInt(p.device_id);
      const name = reqString(p.name, 200);
      return device_id === null || name === null ? null : { device_id, name };
    },
    device_dependencies(p) {
      const device_id = posInt(p.device_id);
      return device_id === null ? null : { device_id };
    },
    doku_gaps(p) {
      const customer_id = posInt(p.customer_id);
      return customer_id === null ? null : { customer_id };
    },
    // Nachzug W4 C1: Suchbegriff für die vorhandene globale Suche (2–100 Zeichen, eine Zeile).
    search(p) {
      const query = typeof p.query === "string" ? p.query.replace(/\s+/g, " ").trim() : "";
      return query.length >= 2 && query.length <= 100 ? { query } : null;
    },
    // `agent_id` landet im Pfad, `type` im Body — beide streng geprüft. `type` ist eine feste
    // Positivliste mit genau den zwei Befehlen, die ein Vorschlag überhaupt anstoßen darf; alles
    // andere (Inventar, Messwerte) ist ohnehin harmlos und braucht keinen Assistenten.
    prepare_reboot(p) {
      const agent_id = posInt(p.agent_id);
      const type = p.type === "RESTART_SERVICE" ? "RESTART_SERVICE" : p.type === "REBOOT" ? "REBOOT" : null;
      if (agent_id === null || type === null) return null;
      if (type === "RESTART_SERVICE") {
        const service = reqString(p.service, 100);
        if (service === null) return null;
        return { agent_id, type, params: { service } };
      }
      return { agent_id, type, params: {} };
    },
    add_device(p) {
      const rack_id = posInt(p.rack_id);
      const name = reqString(p.name, 200);
      const type = typeof p.type === "string" && DEVICE_TYPES.includes(p.type) ? p.type : null;
      const height_u = posInt(p.height_u, 60); // no real rack exceeds ~60 HE
      const position_u = posInt(p.position_u, 200);
      const port_count = nonNegInt(p.port_count, 512, 0);
      const sfp_port_count = nonNegInt(p.sfp_port_count, 64, 0);
      const poe = optBool(p.poe, false);
      if ([rack_id, name, type, height_u, position_u, port_count, sfp_port_count, poe].some((v) => v === null)) return null;
      return { rack_id, name, type, height_u, position_u, port_count, sfp_port_count, poe };
    },
  };

  // Server-to-server call over the internal Docker network (doku and know both sit in the `edge`
  // network) — never a browser cross-origin request, so this needs no CORS/cookie handling at all.
  // Read-only fallback: reuses know's own existing KB-assistant endpoint rather than reimplementing
  // retrieval+answering here.
  // Zeitgrenze 8 s (Architekturbericht 2026-09-22, Wunsch 1): das war der einzige fetch() im ganzen
  // Stack ohne AbortController — antwortet know nicht, hing die Assistenten-Anfrage bis zum
  // Node-Standard-Timeout und blockierte den Rückfall auf „Aktion kenne ich nicht". Gleiche Größe
  // wie tickets/lib/know-search.js.
  const KNOW_TIMEOUT_MS = 8000;
  // Über know's internen Pfad mit Dienst-Token (serviceFetch) — /api/assistant liegt
  // hinter know's eigener Sperre (Caddy-Geheimnis) und antwortete doku immer mit 403.
  async function searchKnow(question, askedBy, req) {
    const u8 = (v) => Buffer.from(String(v || ""), "utf8").toString("latin1");
    if (!SERVICE_READY) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), KNOW_TIMEOUT_MS);
    let res;
    try {
      res = await serviceAuth.serviceFetch("know", `${process.env.KNOW_URL || "http://know:3000"}/api/internal/assistant`, {
        iss: "doku",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // Wie die Authentik-Header: UTF-8-Bytes als latin1, know liest sie mit headerUtf8().
          "X-Asked-By": Buffer.from(String(askedBy || "unbekannt").slice(0, 200), "utf8").toString("latin1"),
          // know prüft seit 2026-12-02 das Leserecht des Endnutzers (know.lesen) selbst.
          "X-Console-Actor": u8(headerUtf8(req, "X-Authentik-Username").slice(0, 150)),
          "X-Console-Groups": u8(headerUtf8(req, "X-Authentik-Groups")),
          // Uid für den Kundenkreis in know (Vertrag kk2); nur wenn bekannt.
          ...(/^[A-Za-z0-9._:-]{1,128}$/.test(headerUtf8(req, "X-Authentik-Uid")) ? { "X-Console-Uid": headerUtf8(req, "X-Authentik-Uid") } : {}),
        },
        body: JSON.stringify({ question, history: [] }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`know request failed (${res.status})`);
    return res.json();
  }

  // `scopeCustomerId`, when given, limits the rack/device/port/connection detail to that one
  // customer — the assistant previously always received every customer's full topology regardless of
  // which page the question was actually asked from. The customer name list itself stays unscoped
  // (cheap, low-sensitivity — just company names, needed either way so the assistant can recognize a
  // request about a *different* customer and decline it rather than silently act on stale/no data).
  // Falls back to the full topology when no scope is given (e.g. asked from the customer-list page,
  // where the request might reasonably be about any customer).
  // Ohne Kundenbezug (Gutachten 2026-09-26, Befund 4) gehen nur die Kundennamen an die API, keine
  // Schränke, Geräte, Ports oder Verbindungen: vorher las ein Aufruf ohne customerId die Topologie
  // ALLER Kunden und schickte sie mit — mehr Kundendaten nach außen, als eine Frage je braucht.
  // Der Assistent fragt dann nach dem Kunden; mit geöffnetem Kunden gilt der Filter unten.
  // Kundenkreis (Spec 4.5, P6): `kk` ist req.scope. Die Namensliste und jede Topologie kommen nur aus
  // Kunden im Kreis — ein beschränktes Konto schickt dem Modell nie den Namen eines fremden Kunden.
  async function buildAssistantContext(scopeCustomerId, kk) {
    const scoped = Number.isInteger(scopeCustomerId) && scopeCustomerId > 0;
    const customerList = `SELECT id, name FROM customers WHERE deleted_at IS NULL AND ${kk.sql("id")} ORDER BY name`;
    if (!scoped) {
      const { rows } = await pool.query(customerList);
      return (
        rows.map((c) => `Kunde "${c.name}" (customer_id=${c.id})\n`).join("") +
        "\nKEIN KUNDE GEÖFFNET: Schränke, Geräte, Ports und Verbindungen werden nur mit Kundenbezug mitgeschickt. " +
        "Braucht die Anfrage sie, antworte mit understood=false und bitte darum, zuerst den Kunden zu öffnen.\n"
      );
    }
    const id = [scopeCustomerId];
    const [customers, racks, devices, ports, connections] = await Promise.all([
      // Alle Namen (ohne Topologie) bleiben drin: nur so erkennt das Modell, dass eine Anfrage einen
      // ANDEREN Kunden meint, statt sie auf die Schränke des geöffneten zu legen.
      pool.query(customerList),
      pool.query(
        `SELECT r.id, r.customer_id, r.name, r.height_u, r.room_row, r.room_pos, rr.name AS room_name
           FROM racks r LEFT JOIN rack_rooms rr ON rr.id = r.room_id WHERE r.customer_id = $1 ORDER BY r.name`,
        id
      ),
      pool.query(
        `SELECT d.id, d.rack_id, d.name, d.type, d.position_u, d.height_u, d.shelf_id, d.planned, d.plan_note
       FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1 ORDER BY d.rack_id, d.position_u`,
        id
      ),
      pool.query(
        `SELECT p.id, p.device_id, p.port_number, p.kind, p.mark
       FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
       WHERE r.customer_id = $1 ORDER BY p.device_id, p.kind, p.port_number`,
        id
      ),
      pool.query(
        `SELECT c.id, c.port_a_id, c.port_b_id, c.vlan, c.end_name, c.end_room, c.cable_no, c.planned
       FROM connections c
       JOIN ports pa ON pa.id = c.port_a_id JOIN devices da ON da.id = pa.device_id JOIN racks ra ON ra.id = da.rack_id
       WHERE ra.customer_id = $1`,
        id
      ),
    ]);
    const connectedPortIds = new Set();
    connections.rows.forEach((c) => {
      connectedPortIds.add(c.port_a_id);
      connectedPortIds.add(c.port_b_id);
    });

    // Computed here (deterministic server code), not left for the model to work out from raw
    // positions — free-slot arithmetic is exactly the kind of thing an LLM gets subtly wrong.
    function freeSlots(rackDevices, rackHeight) {
      const occupied = new Array(rackHeight + 1).fill(false);
      for (const d of rackDevices) {
        // Tischgeräte auf Fachböden belegen keine HE (der Boden tut es).
        if (d.shelf_id == null) for (let u = d.position_u; u < d.position_u + d.height_u; u++) occupied[u] = true;
      }
      const ranges = [];
      let start = null;
      for (let u = 1; u <= rackHeight; u++) {
        if (!occupied[u] && start === null) start = u;
        if ((occupied[u] || u === rackHeight) && start !== null) {
          const end = occupied[u] ? u - 1 : u;
          ranges.push(end > start ? `HE ${start}-${end}` : `HE ${start}`);
          start = null;
        }
      }
      return ranges;
    }

    let text = "";
    for (const c of customers.rows) {
      text += `Kunde "${c.name}" (customer_id=${c.id}):\n`;
      for (const r of racks.rows.filter((r) => r.customer_id === c.id)) {
        const rackDevices = devices.rows.filter((d) => d.rack_id === r.id);
        const free = freeSlots(rackDevices, r.height_u);
        const where = r.room_name ? `, steht im Raum "${r.room_name}" Reihe ${r.room_row} Platz ${r.room_pos}` : "";
        text += `  Schrank "${r.name}" (rack_id=${r.id}, ${r.height_u} HE${where}, freie Positionen: ${
        free.length > 0 ? free.join(", ") : "keine"
      }):\n`;
        for (const d of rackDevices) {
          const plan = d.planned ? `, NUR GEPLANT${d.plan_note ? ` (${d.plan_note})` : ""}, noch nicht eingebaut` : "";
          text += d.shelf_id != null
            ? `    Gerät "${d.name}" (device_id=${d.id}, Typ ${d.type}, steht auf dem Fachboden in HE ${d.position_u}${plan}):\n`
            : `    Gerät "${d.name}" (device_id=${d.id}, Typ ${d.type}, HE ${d.position_u}-${d.position_u + d.height_u - 1}${plan}):\n`;
          for (const p of ports.rows.filter((p) => p.device_id === d.id)) {
            text += `      Port ${p.port_number} (port_id=${p.id}, ${p.kind}, ${connectedPortIds.has(p.id) ? "belegt" : p.mark || "frei"})\n`;
          }
        }
      }
    }
    if (connections.rows.length > 0) {
      text += "\nBestehende Verbindungen:\n";
      for (const c of connections.rows) {
        text += `  connection_id=${c.id}: port_a_id=${c.port_a_id} <-> ${c.port_b_id ? `port_b_id=${c.port_b_id}` : `Gerät außerhalb des Schranks "${c.end_name}"${c.end_room ? ` (${c.end_room})` : ""}`}${c.vlan ? ", VLAN " + c.vlan : ""}${c.cable_no ? `, Kabelnummer ${c.cable_no}` : ""}${c.planned ? ", NUR GEPLANT, noch nicht gesteckt" : ""}\n`;
      }
    }
    return text;
  }

  // --- Rate limiting, /api/assistant/interpret only ---
  // This is the one route in this file that makes a real, billed Anthropic API call per request —
  // every other endpoint here is a plain DB-backed CRUD operation with no external cost or rate limit
  // of its own, so this limiter is deliberately scoped to just this route rather than applied
  // globally. Single-container deployment (see docker-compose.yml — one `doku` replica), so a simple
  // in-process fixed-window counter is sufficient; no Redis/shared store needed.
  const ASSISTANT_RATE_LIMIT = 15; // requests
  const ASSISTANT_RATE_WINDOW_MS = 60 * 1000; // per rolling window, reset per key
  const assistantRateState = new Map(); // key -> { count, windowStart }

  function assistantRateKey(req) {
    const email = headerUtf8(req, "X-Authentik-Email");
    if (email) return "user:" + email;
    // Only reached if Authentik's own header is ever missing on an authenticated request (shouldn't
    // happen in normal operation, since Caddy's forward_auth sets it before this app ever sees the
    // request) — falls back to the client IP (trustworthy: app.set("trust proxy", true) above, and
    // Caddy is the only thing that can reach this container).
    return "ip:" + (req.ip || "unknown");
  }

  // Plain fixed-window counter, not a sliding log — doesn't need to retain individual request
  // timestamps (bounded memory per key), at the cost of allowing a short burst right at a window
  // boundary. That trade-off is fine for "stop runaway/accidental cost", which is what this is for.
  // Zweiter Versuch, wenn die Modellantwort kein JSON war (einmal, zählt im Mengenbegrenzer mit).
  const ASSISTANT_JSON_RETRY =
    "Deine letzte Antwort war kein gültiges JSON. Antworte jetzt NUR mit dem JSON-Objekt nach den Regeln oben — " +
    "ohne Text davor oder danach, ohne Markdown.";

  // Geöffnetes Gerät aus dem Seitenkontext gegen die Datenbank: nur ein Gerät DIESES Kunden zählt.
  // device = { key, name } aus assistantForeign.pageDevice(); Ergebnis { key, name } mit dem Namen aus
  // der Datenbank, sonst null.
  async function assistantDeviceOfCustomer(customerId, device) {
    if (!device) return null;
    const id = Number(device.key.slice(1));
    const { rows } = device.key[0] === "g"
      ? await pool.query(`SELECT name FROM general_devices WHERE id = $1 AND customer_id = $2`, [id, customerId])
      : await pool.query(`SELECT d.name FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = $1 AND r.customer_id = $2`, [id, customerId]);
    return rows[0] ? { key: device.key, name: String(rows[0].name || "") } : null;
  }

  // Gerätename → Schlüssel innerhalb eines Kunden (Übergaben des Assistenten, assistant-handoff.js
  // nameResolvers): genau ein Gerät mit diesem Namen (ohne Groß-/Kleinschreibung) oder genau ein
  // Teiltreffer → { key }; mehrere → { candidates } für die Rückfrage; nichts → null
  // (assistantForeign.pickByName).
  const likePattern = (text) => text.replace(/[\\%_]/g, (c) => `\\${c}`);
  async function assistantDeviceByName(customerId, name) {
    const text = String(name || "").trim();
    if (!text) return null;
    const { rows } = await pool.query(
      `SELECT 'g' || gd.id AS key, gd.name, lower(btrim(gd.name)) = lower($2) AS exact
       FROM general_devices gd
      WHERE gd.customer_id = $1 AND gd.name ILIKE '%' || $3 || '%'
     UNION ALL
     SELECT 'r' || d.id AS key, d.name, lower(btrim(d.name)) = lower($2) AS exact
       FROM devices d JOIN racks r ON r.id = d.rack_id
      WHERE r.customer_id = $1 AND d.name ILIKE '%' || $3 || '%'
      ORDER BY 3 DESC, 2 LIMIT 6`,
      [customerId, text, likePattern(text)]
    );
    return assistantForeign.pickByName(rows, text);
  }

  // Zahl statt Schlüssel (das Modell liest device_id=5 aus der Schrankliste): Schrankgerät r<n> des
  // Kunden, sonst allgemeines Gerät g<n> des Kunden, sonst null.
  async function assistantDeviceByNumber(customerId, n) {
    if (!Number.isInteger(n) || n <= 0) return null;
    for (const key of [`r${n}`, `g${n}`]) {
      if (await assistantDeviceOfCustomer(customerId, { key })) return { key };
    }
    return null;
  }

  // Kundenname → lokale Kundennummer (dieselbe Menge wie die Kundenliste im Prompt: deleted_at IS NULL).
  // kk: Kundenkreis (P6) — nur Kunden, die auch in der Namensliste des Prompts stehen.
  async function assistantCustomerByName(name, kk) {
    const text = String(name || "").trim();
    if (!text) return null;
    const { rows } = await pool.query(
      `SELECT id::text AS key, name, lower(btrim(name)) = lower($1) AS exact
       FROM customers WHERE deleted_at IS NULL AND ${kk.sql("id")} AND name ILIKE '%' || $2 || '%'
      ORDER BY 3 DESC, 2 LIMIT 6`,
      [text, likePattern(text)]
    );
    return assistantForeign.pickByName(rows, text);
  }

  function assistantRateLimited(req) {
    const key = assistantRateKey(req);
    const now = Date.now();
    const entry = assistantRateState.get(key);
    if (!entry || now - entry.windowStart >= ASSISTANT_RATE_WINDOW_MS) {
      assistantRateState.set(key, { count: 1, windowStart: now });
      return false;
    }
    entry.count++;
    return entry.count > ASSISTANT_RATE_LIMIT;
  }

  // Without this, assistantRateState would grow by one entry per distinct user/IP forever and never
  // shrink (a real memory leak over the container's lifetime, however slow) — sweep anything whose
  // window has long since expired. .unref() so this timer alone never keeps the process alive.
  setInterval(() => {
    const cutoff = Date.now() - ASSISTANT_RATE_WINDOW_MS * 2;
    for (const [key, entry] of assistantRateState) {
      if (entry.windowStart < cutoff) assistantRateState.delete(key);
    }
  }, ASSISTANT_RATE_WINDOW_MS).unref();

  // Obergrenze je Nachricht (und je Verlaufseintrag) an den Assistenten — eine Anfrage ist ein Satz,
  // kein Dokument; ohne Grenze bezahlte jede Anfrage bis zu 1 MB Eingabetokens.
  const ASSISTANT_MAX_CHARS = 4000;
  // Sammel-Katalog des Assistenten (Paket P5, Welle A): serverseitig vom Kundenstamm für den
  // angemeldeten Nutzer (Dienst-Token, Allowlist doku in customers/lib/caller-auth.js), kurz gecacht.
  // Ein Feld `assistantCatalog` im Browser-Request wird ignoriert.
  const assistantCatalogClient = ASSISTANT_HANDOFF.createCatalogClient({ app: "doku" });
  const loadAssistantCatalog = (req) => assistantCatalogClient.forUser(
    headerUtf8(req, "X-Authentik-Username"),
    headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean)
  );
  app.post("/api/assistant/interpret", rateLimit.perUser(15, "assistant", currentUser), async (req, res) => {
    if (!anthropicGuard.requireConfigured(req, res)) return;
    const message = String(req.body.message || "").trim();
    if (!message) return res.status(400).json({ error: "Nachricht fehlt" });
    if (message.length > ASSISTANT_MAX_CHARS) return res.status(400).json({ error: "Nachricht ist zu lang." });
    if (assistantRateLimited(req)) {
      return res.status(429).json({ error: "Zu viele Anfragen an den Assistenten. Bitte kurz warten und erneut versuchen." });
    }

    try {
      // The host page (doku's own app.js) sends which customer/rack the user is currently looking
      // at, if any — only a bare integer id is trusted from it, and buildAssistantContext filters via
      // a parameterized WHERE, so a garbage/forged value just falls back to "no scope" (= customer
      // names only, no topology) rather than being usable to probe anything.
      // Sammel-Katalog vom Kundenstamm (Paket P5), hier noch einmal vollständig geprüft — der Host
      // entsteht später aus Slug + DOMAIN, nie aus einer Antwort oder dem Request.
      const assistantEntries = ASSISTANT_HANDOFF.sanitizeCatalog(await loadAssistantCatalog(req));
      const pageContext = req.body.pageContext || {};
      const rawCustomerId = pageContext.customerId;
      let scopeCustomerId = Number.isInteger(rawCustomerId) ? rawCustomerId : parseInt(rawCustomerId, 10);
      // Aktiver Kunde der Ops-Console (Vertrag 2.5): die Shell reicht die ZENTRALE Kunden-ID durch
      // (`context.customer`, uuid). Sie begrenzt den Kontext auf diesen einen Kunden — sie ist
      // ausdrücklich KEINE Autorisierungsquelle (Vertrag 1.1, Invariante): sie schränkt nur ein,
      // was der Assistent überhaupt zu sehen bekommt, und jede echte Route prüft weiterhin selbst.
      if (!Number.isInteger(scopeCustomerId) && typeof pageContext.customer === "string" && pageContext.customer) {
        scopeCustomerId = await centralCustomers.findLocalId(pool, pageContext.customer);
      }
      // Nachzug W4 C3: Kunde aus dem Kopf der App-Shell (das Widget schickt seine zentrale Kennung als
      // context.customer). Nur wenn die Seite selbst keinen nennt; aufgelöst wird er gleich darunter
      // IM KREIS des Aufrufers — ein fremder zählt wie keiner.
      const headerCustomer = headerCustomerId(req.body.context);
      if (!Number.isInteger(scopeCustomerId) && headerCustomer) {
        scopeCustomerId = await centralCustomers.findLocalId(pool, headerCustomer);
      }
      // Kundenkreis (P6): ein Kunde im Seitenkontext außerhalb des Kreises zählt wie keiner — dann gehen
      // nur die Namen der eigenen Kunden an das Modell, nie die Topologie eines fremden.
      const kk = scopeOf(req);
      if (Number.isInteger(scopeCustomerId) && !kk.has(scopeCustomerId)) scopeCustomerId = undefined;
      const context = await buildAssistantContext(Number.isInteger(scopeCustomerId) ? scopeCustomerId : undefined, kk);
      // Geöffnetes Gerät (device-page-ui.js): zählt nur, wenn es zum Kunden im Blick gehört — sonst
      // weiß der Assistent nichts davon („dieses Gerät“ führt dann zur Rückfrage).
      const openDevice = Number.isInteger(scopeCustomerId)
        ? await assistantDeviceOfCustomer(scopeCustomerId, assistantForeign.pageDevice(pageContext.device))
        : null;
      // Audit 2026-09-23: history kam ungeprüft durch — kein Array ergab einen TypeError, ein Objekt
      // als content einen 400 der API, und die Länge war nur durch die 1-MB-Grenze gedeckelt (Kosten).
      const history = (Array.isArray(req.body.history) ? req.body.history : [])
        .slice(-6)
        .filter((m) => m && typeof m.content === "string" && m.content.trim())
        .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content.slice(0, ASSISTANT_MAX_CHARS) }));

      // Nachzug W4 C2: Aktionen nach den Rechten des Aufrufers — Lesende sehen Schreibaktionen gar nicht.
      const perms = getPermissions(req);
      const allowed = allowedActions(perms);
      const system =
          "Du bist ein Aktions-Assistent für \"doku\", eine interne App zur Dokumentation von Kunden-Serverschränken " +
          "(Patchfelder, Switches, Verbindungen, VLANs). Du FÜHRST NIE selbst etwas aus — du übersetzt eine Anfrage in " +
          "GENAU EINEN konkreten Vorschlag, den ein Mensch danach noch bestätigen muss.\n\n" +
          "Verfügbare Aktionen und ihre params:\n" +
          [...allowed].map((key) => ACTION_PROMPTS[key]).join("") + "\n" +
          (perms.canWrite ? "" :
            "Der Nutzer darf hier NUR LESEN. Bittet er um eine Änderung (anlegen, umbenennen, verbinden, " +
            "löschen, neu starten): " + JSON.stringify({ understood: false, message: READ_ONLY_MESSAGE }) + "\n\n") +
          // Aktionen anderer Apps (Paket P5): nur, wenn das Widget den Sammel-Katalog mitgeschickt hat.
          assistantForeign.promptSection(assistantEntries) +
          "Aktuelle Daten (Kunden/Schränke/Geräte/Ports mit ihren echten IDs, sowie bestehende Verbindungen):\n" +
          context +
          assistantForeign.deviceContextText(openDevice) +
          "\nRegeln:\n" +
          "- Antworte AUSSCHLIESSLICH mit validem JSON — kein Markdown, keine ```-Zäune, kein Text davor oder danach.\n" +
          "- Erfinde NIEMALS eine ID, die nicht oben im Kontext steht.\n" +
          "- Nenne in description und message NIE interne IDs (wie customer_id=33 oder port_a_id=4) — nur Namen, " +
          "die ein Mensch kennt. IDs gehören ausschließlich in params.\n" +
          "- Nenne in description und message NIE interne Aktionsnamen (wie doku_gaps oder create_connection) — " +
          "beschreibe in Worten, was du tun kannst.\n" +
          // Optionale Angaben einer Übergabe (z. B. Ticket ohne Problemtext) sind kein Grund zur Rückfrage.
          assistantForeign.promptRules(assistantEntries) +
          "- Ist ein belegter, reservierter oder defekter Port als Ziel für create_connection gemeint, oder ist ein Kunde/Schrank/Gerät nicht " +
          "eindeutig auflösbar, oder passt die Anfrage zu keiner der obigen Aktionen: " +
          '{"understood": false, "message": "<kurze, freundliche Erklärung oder Rückfrage auf Deutsch>"}\n' +
          "- Kannst du eindeutig auflösen: " +
          '{"understood": true, "action": "<einer der obigen Aktionsnamen>", ' +
          '"description": "<eine für Menschen verständliche Zusammenfassung auf Deutsch, was passieren würde>", ' +
          '"params": {...}}';
      const ask = async (turns) => {
        const msg = await anthropic.messages.create({ model: "claude-haiku-4-5-20251001", max_tokens: 1000, system, messages: turns });
        return ((msg.content && msg.content[0] && msg.content[0].text) || "").trim();
      };
      const turns = [...history, { role: "user", content: message }];
      let raw = await ask(turns);
      // Zäune, Vorrede, rohe Umbrüche und Kommas zu viel repariert die Bibliothek; eine abgeschnittene
      // Antwort zählt nur als Übergabe (Vorbefüllung), nie als eigene Aktion (Live-Check 2026-10-02).
      // Protokolliert wird nur die FORM der Antwort, nie ihr Inhalt (Kundendaten).
      let parsed = ASSISTANT_HANDOFF.parseAssistantJson(raw);
      // Nicht verwertbar: EINMAL mit dem ausdrücklichen Hinweis „nur JSON“ nachfragen. Der zweite
      // Aufruf zählt im Mengenbegrenzer mit — ist das Kontingent erschöpft, bleibt es bei der Meldung.
      if (!parsed && !assistantRateLimited(req)) {
        console.warn(`doku: Assistent-Antwort war kein JSON, frage einmal nach ${JSON.stringify(ASSISTANT_HANDOFF.describeModelText(raw))}`);
        raw = await ask([...turns, { role: "assistant", content: raw.slice(0, 2000) || "(leer)" }, { role: "user", content: ASSISTANT_JSON_RETRY }]);
        parsed = ASSISTANT_HANDOFF.parseAssistantJson(raw);
      }
      if (!parsed) {
        // Kaputte oder abgeschnittene Modellantwort weich abfangen statt als 500 zu enden (Bauregel
        // 17): die Anfrage war legitim, nur die Antwort nicht verwertbar. Gleiche Form wie eine
        // ehrliche Rückfrage, damit das Widget sie ohne Sonderfall anzeigt.
        console.error(`doku: Assistent-Antwort war kein JSON ${JSON.stringify(ASSISTANT_HANDOFF.describeModelText(raw))}`);
        return res.json({
          understood: false,
          message: "Die Antwort des Assistenten war nicht verwertbar. Bitte die Anfrage anders formulieren oder erneut versuchen.",
        });
      }
      // Interne Kennungen nie im Text für Menschen (Prompt-Regel oben, hier der Nachfilter).
      if (typeof parsed.description === "string") parsed.description = ASSISTANT_HANDOFF.scrubIds(parsed.description);
      if (typeof parsed.message === "string") parsed.message = ASSISTANT_HANDOFF.scrubIds(parsed.message);

      // Aktion einer ANDEREN App („know.create_entry“): Übergabe statt API-Aufruf. Name und Parameter
      // gegen den Katalog geprüft, URL aus Slug + DOMAIN gebaut — nie aus dem Modelltext (Paket P5).
      const scoped = Number.isInteger(scopeCustomerId);
      // Fragt das Modell bei „Lege ein Ticket zu diesem Gerät an“ nach dem Problem (Live-Check 2026-10-02),
      // obwohl Kunde und Gerät bekannt sind: Übergabe ohne Betreff, der Mensch tippt ihn im Ticketdialog.
      // Rückfragen zu Gerät oder Kunde bleiben unberührt.
      const rescued = assistantForeign.ticketHandoffFromQuestion({
        parsed, message, entries: assistantEntries, openDevice, scopeCustomerId: scoped ? scopeCustomerId : null,
      });
      if (rescued) console.info("doku: Assistent-Rückfrage nach dem Problem in Übergabe ohne Betreff umgewandelt");
      const handoffParsed = rescued || parsed;
      const handoffBody = await assistantForeign.handoffResponse({
        parsed: handoffParsed, entries: assistantEntries, domain: DOMAIN, log: console,
        // Dieselbe Menge wie die Kundenliste im Prompt (buildAssistantContext: deleted_at IS NULL) — nie
        // eine Kennung, die das Modell nicht gesehen haben kann.
        centralIdOf: async (localId) => {
          const { rows } = await pool.query(`SELECT central_id FROM customers WHERE id = $1 AND deleted_at IS NULL AND ${kk.sql("id")}`, [localId]);
          return rows[0] && rows[0].central_id ? String(rows[0].central_id) : null;
        },
        customerByName: (name) => assistantCustomerByName(name, kk),
        // Gerät (Name, Zahl, „dieses Gerät“) nur innerhalb des Kunden im Blick; ein Schlüssel, der nicht
        // zu ihm gehört, fällt weg. Ohne Kunde im Blick gibt es keine Geräteauflösung.
        openDevice,
        scopeCustomerId: scoped ? scopeCustomerId : null,
        deviceByName: scoped ? (name) => assistantDeviceByName(scopeCustomerId, name) : null,
        deviceByNumber: scoped ? (n) => assistantDeviceByNumber(scopeCustomerId, n) : null,
        deviceOfCustomer: scoped ? async (key) => ((await assistantDeviceOfCustomer(scopeCustomerId, { key })) ? key : null) : null,
      });
      if (handoffBody) return res.json(handoffBody);

      // Nachzug W4 C2: serverseitig, nicht dem Modell überlassen — eine Aktion, die nicht im Prompt
      // stand (Schreiben ohne Recht), wird nie zum Vorschlag.
      const ownAction = parsed.understood && typeof parsed.action === "string" &&
        (Object.prototype.hasOwnProperty.call(ASSISTANT_ACTIONS, parsed.action) || parsed.action === "search");
      if (ownAction && !allowed.has(parsed.action)) {
        return res.json({ understood: false, message: READ_ONLY_MESSAGE });
      }
      // Nachzug W4 C1: Suche wirklich bedienen — die globale Suche der App im Kreis des Aufrufers,
      // Treffer mit Link. Rein lesend, nichts zu bestätigen.
      if (ownAction && parsed.action === "search") {
        const p = ASSISTANT_PARAM_VALIDATORS.search(parsed.params && typeof parsed.params === "object" ? parsed.params : {});
        if (!p) return res.json({ understood: false, message: "Wonach soll ich suchen? Bitte einen Namen oder Begriff nennen." });
        const includeAgents = typeof deps.hasPermission === "function" && deps.hasPermission(req, "rmm.view");
        const hits = await deps.globalSearch(p.query, { includeAgents, scope: kk });
        return res.json(searchAnswer(p.query, hits));
      }

      if (parsed.understood && typeof parsed.action === "string" && Object.prototype.hasOwnProperty.call(ASSISTANT_ACTIONS, parsed.action)) {
        const endpoint = ASSISTANT_ACTIONS[parsed.action];
        const validParams = ASSISTANT_PARAM_VALIDATORS[parsed.action](
          parsed.params && typeof parsed.params === "object" ? parsed.params : {}
        );
        if (!validParams) {
          // Protokoll mit Aktion und Feldnamen, nie Werten (Live-Check 2026-10-02).
          console.warn(`doku: Assistent-Vorschlag abgelehnt ${JSON.stringify(ASSISTANT_HANDOFF.rejectionInfo({ key: parsed.action, params: parsed.params, result: { error: "invalid_params" } }))}`);
          return res.json({
            understood: false,
            message: "Der Assistent hat ungültige Parameter für diese Aktion vorgeschlagen. Bitte die Anfrage präziser formulieren.",
          });
        }
        // From here on, params is the validator's own whitelist-constructed object — never the raw
        // model output — so both the confirmation text sent to the client and the path built below
        // are always derived from known-good, type-checked values.
        parsed.params = validParams;
        parsed.api = { method: endpoint.method, path: endpoint.path(validParams) };
        // Audit K16: nur ein Agent des Kunden im Blick, Ziel aus der Datenbank (lib/assistant-reboot.js).
        if (parsed.action === "prepare_reboot") {
          return res.json(await rebootProposal(pool, { scopeCustomerId, params: validParams, api: parsed.api, risk: endpoint.risk || "write" }));
        }
        // Risiko reist mit (Vertrag 2.4): `critical` lässt das Widget die ausgeschriebene Eingabe
        // „AUSFÜHREN" verlangen statt eines einfachen Klicks. Die Angabe kommt aus der festen
        // Tabelle oben, nie aus der Modellantwort.
        parsed.risk = endpoint.risk || "write";
        return res.json(parsed);
      }

      // Not a doku action — before giving up, try know.emha.app's knowledge base as a read-only
      // fallback (e.g. "wie setze ich einen SIP-Trunk bei einer 3CX auf" isn't a doku action at all,
      // it's a KB question). Safe to do without confirmation since it's pure retrieval, nothing is
      // ever written.
      try {
        const knowResult = await searchKnow(message, currentUser(req), req);
        if (knowResult && knowResult.found) {
          return res.json({
            understood: true,
            source: "know",
            description: knowResult.answer,
            sources: knowResult.sources || [],
          });
        }
      } catch (err) {
        console.error("know fallback error", err);
      }

      parsed.understood = false;
      parsed.message = parsed.message || "Diese Aktion kenne ich noch nicht.";
      res.json(parsed);
    } catch (err) {
      console.error("assistant interpret error", err);
      res.status(500).json({ understood: false, message: "Der Assistent konnte die Anfrage gerade nicht verarbeiten." });
    }
  });

};
