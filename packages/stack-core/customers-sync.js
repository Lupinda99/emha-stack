// customers-sync — Client-Bibliothek für den zentralen Kundenstamm (`customers`).
//
// Liegt einmal in packages/stack-core (Paket @emha/stack-core); die Apps laden sie mit
// require("@emha/stack-core/customers-sync") — keine Kopien mehr (Architektur-Review M1, 2026-11-19).
//
// Keine npm-Abhängigkeit, nur Node-20-Standard (fetch, AbortController). Braucht
// service-auth.js daneben (Dienst-Token X-Service-Token, Paket service-auth 2026-10-01).
//
// Modell: der Kundenstamm ist die Quelle, die lokale Tabelle der App ist ein CACHE. Gelesen wird
// aus dem Cache (die App läuft also weiter, wenn der Dienst steht), geschrieben wird immer erst
// zentral. Die lokale Tabelle braucht mindestens:
//
//   central_id TEXT UNIQUE NULL, number TEXT, active INTEGER NOT NULL DEFAULT 1,
//   central_version INTEGER
//
// Benutzung:
//
//   const { createCustomerSync, sqliteAdapter, CustomersUnavailableError } = require("./lib/customers-sync");
//   const sync = createCustomerSync({
//     app: "tickets",
//     baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
//     adapter: sqliteAdapter(db, { table: "customers", refs: [["tickets", "customer_id"]] }),
//   });
//   await sync.start();
"use strict";
const { serviceHeaders } = require("./service-auth");

const DEFAULT_INTERVAL_MS = 60000;
const DEFAULT_FRESH_MS = 30000;
const DEFAULT_TIMEOUT_MS = 5000;
const CONTACTS_RETRY_MS = 10000;
const UNAVAILABLE_MESSAGE = "Kundenstamm nicht erreichbar";

// Der Dienst antwortet nicht (Netz, Timeout, 5xx). Die App antwortet darauf mit 503 { error }.
class CustomersUnavailableError extends Error {
  constructor(message, cause) {
    super(message || UNAVAILABLE_MESSAGE);
    this.name = "CustomersUnavailableError";
    this.status = 503;
    if (cause) this.cause = cause;
  }
}

// --- Adapter --------------------------------------------------------------------------------------
// Ein Adapter kapselt die lokale Tabelle. Alle Methoden dürfen synchron ODER Promise-basiert sein;
// die Bibliothek awaitet grundsätzlich.
//
//   listLocal()                 -> [{ id, name, central_id, number, active, central_version }]
//   findByCentralId(centralId)  -> Zeile | null
//   findByLocalId(id)           -> Zeile | null
//   insert({ name, central_id, number, active, central_version })  -> neue Zeile (plus `defaults`-Spalten)
//   update(localId, patch)      -> geänderte Zeile
//   remapRefs(fromLocalId, toLocalId) -> void

// `defaults`: Objekt oder Funktion → zusätzliche Spalten für INSERT (z. B. created_at, wenn die
// App-Tabelle dort NOT NULL ohne DEFAULT hat). Die Bibliothek schreibt sonst nur die fünf
// Sync-Spalten.
function resolveDefaults(defaults) {
  return (typeof defaults === "function" ? defaults() : defaults) || {};
}
function extraColumns(d) {
  return Object.keys(d).filter((k) => !["name", "central_id", "number", "active", "central_version", "id"].includes(k)).map((k) => [k, d[k]]);
}

function sqliteAdapter(db, { table = "customers", refs = [], defaults = null } = {}) {
  const t = quoteIdent(table);
  const select = `SELECT * FROM ${t}`;
  return {
    kind: "sqlite",
    listLocal() {
      return db.prepare(`${select} ORDER BY id ASC`).all();
    },
    findByCentralId(centralId) {
      return db.prepare(`${select} WHERE central_id = ?`).get(centralId) || null;
    },
    findByLocalId(id) {
      return db.prepare(`${select} WHERE id = ?`).get(id) || null;
    },
    // Lokale Zeile ohne central_id mit (fast) gleichem Namen — fuer den Fall, dass die Adoption
    // beim Start fehlschlug (Kundenstamm noch nicht hochgefahren) und der erste Pull sonst eine
    // Dublette anlegen wuerde (UNIQUE customers.name, live auf Prod 2026-09-21 gesehen).
    findUnlinkedByName(name) {
      return db.prepare(`${select} WHERE central_id IS NULL AND lower(trim(name)) = lower(trim(?))`).get(name) || null;
    },
    insert(row) {
      // defaults nur EINMAL auswerten (ein randomUUID() darin muss der eingefuegte Wert sein).
      const d = resolveDefaults(defaults);
      const extra = extraColumns(d);
      const cols = ["name", "central_id", "number", "active", "central_version", ...extra.map(([k]) => k)];
      const vals = [row.name, row.central_id || null, row.number || null, row.active == null ? 1 : row.active, row.central_version || null, ...extra.map(([, v]) => v)];
      // Tabellen mit TEXT-Primaerschluessel (speak) liefern keine brauchbare lastInsertRowid —
      // dann kommt die id aus defaults und wird zum Zurücklesen benutzt.
      if (d.id != null) { cols.unshift("id"); vals.unshift(d.id); }
      const info = db
        .prepare(`INSERT INTO ${t} (${cols.map(quoteIdent).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
        .run(...vals);
      return this.findByLocalId(d.id != null ? d.id : info.lastInsertRowid);
    },
    update(localId, patch) {
      const keys = Object.keys(patch);
      if (!keys.length) return this.findByLocalId(localId);
      const sets = keys.map((k) => `${quoteIdent(k)} = ?`).join(", ");
      db.prepare(`UPDATE ${t} SET ${sets} WHERE id = ?`).run(...keys.map((k) => patch[k]), localId);
      return this.findByLocalId(localId);
    },
    remapRefs(fromLocalId, toLocalId) {
      for (const [refTable, refColumn] of refs) {
        db.prepare(`UPDATE ${quoteIdent(refTable)} SET ${quoteIdent(refColumn)} = ? WHERE ${quoteIdent(refColumn)} = ?`).run(toLocalId, fromLocalId);
      }
    },
    // Endgültiges Löschen (Kundenstamm hat den Kunden nach 30 Tagen Papierkorb ausgeräumt):
    // erst die referenzierenden Zeilen aus `refs`, dann der Kunde — eine Transaktion.
    purge(localId) {
      db.transaction(() => {
        for (const [refTable, refColumn] of refs) {
          db.prepare(`DELETE FROM ${quoteIdent(refTable)} WHERE ${quoteIdent(refColumn)} = ?`).run(localId);
        }
        db.prepare(`DELETE FROM ${t} WHERE id = ?`).run(localId);
      })();
    },
  };
}

// node-pg. `activeType` sagt, ob die Spalte `active` integer (0/1) oder boolean ist — doku hat
// boolean, die SQLite-Apps integer.
function pgAdapter(pool, { table = "customers", refs = [], activeType = "int", defaults = null } = {}) {
  const t = quoteIdent(table);
  const bool = activeType === "bool";
  const toActive = (v) => (bool ? !!v : v ? 1 : 0);
  return {
    kind: "pg",
    async listLocal() {
      const r = await pool.query(`SELECT * FROM ${t} ORDER BY id ASC`);
      return r.rows;
    },
    async findByCentralId(centralId) {
      const r = await pool.query(`SELECT * FROM ${t} WHERE central_id = $1`, [centralId]);
      return r.rows[0] || null;
    },
    async findByLocalId(id) {
      const r = await pool.query(`SELECT * FROM ${t} WHERE id = $1`, [id]);
      return r.rows[0] || null;
    },
    async findUnlinkedByName(name) {
      const r = await pool.query(`SELECT * FROM ${t} WHERE central_id IS NULL AND lower(trim(name)) = lower(trim($1)) LIMIT 1`, [name]);
      return r.rows[0] || null;
    },
    async insert(row) {
      const d = resolveDefaults(defaults);
      const extra = extraColumns(d);
      const cols = ["name", "central_id", "number", "active", "central_version", ...extra.map(([k]) => k)];
      const vals = [row.name, row.central_id || null, row.number || null, toActive(row.active == null ? 1 : row.active), row.central_version || null, ...extra.map(([, v]) => v)];
      const r = await pool.query(
        `INSERT INTO ${t} (${cols.map(quoteIdent).join(", ")}) VALUES (${cols.map((_, i) => "$" + (i + 1)).join(", ")}) RETURNING *`,
        vals
      );
      return r.rows[0];
    },
    async update(localId, patch) {
      const keys = Object.keys(patch);
      if (!keys.length) return this.findByLocalId(localId);
      const sets = keys.map((k, i) => `${quoteIdent(k)} = $${i + 1}`).join(", ");
      const values = keys.map((k) => (k === "active" ? toActive(patch[k]) : patch[k]));
      const r = await pool.query(`UPDATE ${t} SET ${sets} WHERE id = $${keys.length + 1} RETURNING *`, [...values, localId]);
      return r.rows[0];
    },
    async remapRefs(fromLocalId, toLocalId) {
      for (const [refTable, refColumn] of refs) {
        await pool.query(`UPDATE ${quoteIdent(refTable)} SET ${quoteIdent(refColumn)} = $1 WHERE ${quoteIdent(refColumn)} = $2`, [toLocalId, fromLocalId]);
      }
    },
    async purge(localId) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const [refTable, refColumn] of refs) {
          await client.query(`DELETE FROM ${quoteIdent(refTable)} WHERE ${quoteIdent(refColumn)} = $1`, [localId]);
        }
        await client.query(`DELETE FROM ${t} WHERE id = $1`, [localId]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

// Tabellen- und Spaltennamen stehen im Code der App, nicht in einer Anfrage — trotzdem werden sie
// zitiert und geprüft, damit ein Tippfehler nicht als SQL-Fragment durchgeht.
function quoteIdent(name) {
  const s = String(name);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) throw new Error(`Ungültiger Bezeichner: ${s}`);
  return `"${s}"`;
}

// --- Endgültig gelöschte Kunden (für Apps ohne lokale Kundentabelle) ------------------------------
// Apps wie go, know, share und lookup halten keinen Kunden-Cache, sondern nur die Kennung
// (`customer_central_id`) an ihren Datensätzen und lesen `/api/internal/customers?since=0` über
// einen eigenen Proxy. purgedIdsOf() liefert aus genau dieser Liste die Kennungen, deren Daten die
// App endgültig löschen muss (Audit E6, 2026-12-02):
//   - Der Endkunde (nach allen Zusammenführungen über `mergedInto`) trägt `purgedAt` — die
//     Papierkorb-Frist ist abgelaufen oder ein Admin hat endgültig gelöscht. Zusammengeführte
//     Quellen gehen mit dem Ziel (customers/lib/trash.js, mergedSourcesOf).
//   - Bewusst streng: eine Kette, die ins Leere oder im Kreis läuft, gilt NICHT als gelöscht, auch
//     wenn die Quelle selbst `purgedAt` trägt. Lebt das Ziel, gehören die Daten dem Ziel.
// Rein, ohne Netz: der Aufrufer reicht die Zeilen eines ERFOLGREICHEN Abrufs herein.
function purgedIdsOf(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byId = new Map(list.filter((c) => c && c.id).map((c) => [String(c.id), c]));
  const out = new Set();
  for (const id of byId.keys()) {
    let cur = byId.get(id);
    for (let hops = 0; cur && cur.mergedInto && hops < 20; hops++) cur = byId.get(String(cur.mergedInto));
    if (cur && !cur.mergedInto && cur.purgedAt) out.add(id);
  }
  return out;
}

// --- Synchronisation ------------------------------------------------------------------------------
function createCustomerSync({
  app,
  baseUrl = "http://customers:3000",
  adapter,
  intervalMs = DEFAULT_INTERVAL_MS,
  freshMs = DEFAULT_FRESH_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl,
  log = console,
} = {}) {
  if (!adapter) throw new Error("customers-sync: adapter fehlt");
  if (!app) throw new Error("customers-sync: app fehlt");
  const root = String(baseUrl).replace(/\/+$/, "");
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));

  const state = { lastPullAt: 0, lastError: null, version: 0, reachable: false, contacts: new Map(), contactsLoaded: false, lastContactAttempt: 0 };
  let timer = null;
  let running = null;

  // Je Aufruf neu: das Dienst-Token gilt nur einmal (jti) und höchstens 5 Minuten.
  function headers(actor) {
    const h = { accept: "application/json" };
    if (actor) h["X-Actor"] = String(actor).slice(0, 150);
    return serviceHeaders("customers", { iss: app, headers: h });
  }

  // Ein Aufruf des Kundenstamms. Netzfehler und Timeout werden zu CustomersUnavailableError;
  // eine fachliche Absage (400/404/409) zu einem Fehler mit `status` und dem Rumpf der Antwort.
  async function call(method, pathname, { body, actor } = {}) {
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await doFetch(root + pathname, {
        method,
        headers: body ? { ...headers(actor), "content-type": "application/json" } : headers(actor),
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      state.reachable = false;
      state.lastError = String((err && err.message) || err);
      throw new CustomersUnavailableError(UNAVAILABLE_MESSAGE, err);
    } finally {
      clearTimeout(timerId);
    }
    if (res.status === 204) {
      state.reachable = true;
      return {};
    }
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (res.status >= 500) {
      state.reachable = false;
      state.lastError = `HTTP ${res.status}`;
      throw new CustomersUnavailableError(UNAVAILABLE_MESSAGE);
    }
    if (!res.ok) {
      state.reachable = true;
      const err = new Error(data.error || `Kundenstamm meldet Fehler (${res.status})`);
      err.status = res.status;
      if (data.existing) err.existing = data.existing;
      throw err;
    }
    state.reachable = true;
    state.lastError = null;
    return data;
  }

  async function localRows() {
    return (await adapter.listLocal()) || [];
  }

  // `since` kommt aus dem Cache selbst (höchste gesehene central_version) — damit übersteht der
  // Stand jeden Neustart, ohne dass die App irgendwo einen Zeiger speichern müsste.
  function sinceOf(rows) {
    let max = 0;
    for (const r of rows) {
      const v = Number(r.central_version || 0);
      if (Number.isFinite(v) && v > max) max = v;
    }
    return max;
  }

  async function pull() {
    const rows = await localRows();
    // Ansprechpartner liegen nur im Arbeitsspeicher, `since` aber im persistierten Cache: nach
    // einem Neustart lieferte der Kundenstamm deshalb nur geaenderte Kontakte. Bis der erste
    // vollstaendige Durchgang gelungen ist, wird darum alles (since=0) geholt.
    const since = state.contactsLoaded ? sinceOf(rows) : 0;
    const data = await call("GET", `/api/internal/customers?since=${since}`);
    const customers = Array.isArray(data.customers) ? data.customers : [];

    // Erster Durchgang: anlegen und aktualisieren. Zusammenführungen erst danach, weil das Ziel
    // in derselben Antwort stecken kann und dann noch nicht lokal existierte.
    let purges = 0;
    for (const c of customers) {
      if (!c || !c.id) continue;
      const local = await adapter.findByCentralId(c.id);
      // Endgültig gelöscht (30 Tage Papierkorb im Kundenstamm abgelaufen): lokal samt
      // referenzierender Zeilen entfernen — das ist die "systemweite" Löschung.
      if (c.purgedAt) {
        if (local) {
          try {
            await adapter.purge(local.id);
            purges += 1;
          } catch (err) {
            log.error(`[customers-sync ${app}] endgültiges Löschen von ${c.id} fehlgeschlagen:`, err && err.message);
          }
        }
        continue;
      }
      const active = c.deletedAt || c.mergedInto ? 0 : 1;
      if (!local) {
        // Gleichnamige lokale Zeile ohne central_id (Adoption beim Start fehlgeschlagen)? Dann
        // verknuepfen statt anlegen — sonst UNIQUE-Verletzung auf name in jedem weiteren Pull.
        const unlinked = adapter.findUnlinkedByName ? await adapter.findUnlinkedByName(c.name) : null;
        if (unlinked) {
          await adapter.update(unlinked.id, { central_id: c.id, name: c.name, number: c.number || null, active, central_version: c.version });
          continue;
        }
        // Für einen Kunden, den diese App nie hatte und der schon weg ist, legen wir nichts an.
        if (!active) continue;
        await adapter.insert({ name: c.name, central_id: c.id, number: c.number || null, active: 1, central_version: c.version });
        continue;
      }
      await adapter.update(local.id, { name: c.name, number: c.number || null, active, central_version: c.version });
    }

    let merges = 0;
    for (const c of customers) {
      if (!c || !c.mergedInto) continue;
      const local = await adapter.findByCentralId(c.id);
      const target = await adapter.findByCentralId(c.mergedInto);
      if (!local || !target || local.id === target.id) continue;
      await adapter.remapRefs(local.id, target.id);
      await adapter.update(local.id, { active: 0 });
      merges++;
    }

    if (Array.isArray(data.contacts)) {
      for (const contact of data.contacts) {
        if (!contact || !contact.id) continue;
        // Erst überall entfernen: nach einem Merge steht derselbe Kontakt unter einem anderen
        // Kunden, und die alte Liste hielte ihn sonst doppelt.
        for (const [key, list] of state.contacts) {
          const next = list.filter((x) => x.id !== contact.id);
          if (next.length !== list.length) state.contacts.set(key, next);
        }
        if (contact.deletedAt) continue;
        const list = state.contacts.get(contact.customerId) || [];
        list.push(contact);
        state.contacts.set(contact.customerId, list);
      }
    }

    if (Array.isArray(data.contacts)) state.contactsLoaded = true;
    state.version = Number(data.version) || state.version;
    state.lastPullAt = Date.now();
    return { customers: customers.length, merges, purges, version: state.version };
  }

  // Übernahme: lokale Zeilen ohne central_id dem Kundenstamm zuordnen (oder dort anlegen).
  // Idempotent und additiv — es wird nie etwas gelöscht.
  async function adopt() {
    const rows = await localRows();
    let matched = 0;
    let created = 0;
    let mergedLocally = 0;
    for (const row of rows) {
      if (row.central_id) continue;
      if (!row.name || !String(row.name).trim()) continue;
      const data = await call("POST", "/api/internal/customers/match", { body: { name: row.name, origin_app: app } });
      const c = data && data.customer;
      if (!c || !c.id) continue;
      if (data.created) created++;
      else matched++;
      // Zwei lokale Zeilen können auf denselben zentralen Kunden zeigen (gleicher Name, anders
      // geschrieben). central_id ist lokal UNIQUE — also die zweite Zeile auf die erste umbiegen.
      const owner = await adapter.findByCentralId(c.id);
      if (owner && owner.id !== row.id) {
        await adapter.remapRefs(row.id, owner.id);
        await adapter.update(row.id, { active: 0 });
        mergedLocally++;
        continue;
      }
      await adapter.update(row.id, { central_id: c.id, name: c.name, number: c.number || null, central_version: c.version, active: c.deletedAt ? 0 : 1 });
    }
    return { matched, created, mergedLocally };
  }

  // Zustandsmeldung an den Kundenstamm (Abgleich-Dashboard, `reconcile_findings`): nach jedem
  // Abgleichlauf. Bewusst NICHT über call(): ein Fehler dieser Meldung darf `state.lastError`
  // nicht überschreiben, sonst stünde in der Oberfläche ein Fehler, den es gar nicht gab.
  // Ein Kundenstamm ohne diesen Endpunkt (404) ist kein Fehler — dann bleibt es beim alten Stand.
  async function reportStatus() {
    let unadopted = 0;
    try {
      const rows = await localRows();
      for (const r of rows) if (!r.central_id) unadopted++;
    } catch {
      unadopted = 0;
    }
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await doFetch(root + "/api/internal/sync-status", {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ app, lastPullAt: state.lastPullAt, lastError: state.lastError, version: state.version, unadopted }),
        signal: controller.signal,
      });
    } catch {
      // Der Kundenstamm ist ohnehin gerade nicht erreichbar — das steht schon in state.lastError.
    } finally {
      clearTimeout(timerId);
    }
  }

  // Fehler beim Hintergrund-Abgleich werden geloggt, nicht geworfen: der Cache bleibt stehen und
  // die App bedient weiter Anfragen.
  async function safePull(reason) {
    if (running) return running;
    state.lastContactAttempt = Date.now();
    running = (async () => {
      try {
        return await pull();
      } catch (err) {
        state.lastError = String((err && err.message) || err);
        if (log && typeof log.warn === "function") log.warn(`customers-sync (${app}): Abgleich fehlgeschlagen (${reason}): ${state.lastError}`);
        return null;
      } finally {
        await reportStatus();
        running = null;
      }
    })();
    return running;
  }

  return {
    async start() {
      try {
        await adopt();
      } catch (err) {
        state.lastError = String((err && err.message) || err);
        if (log && typeof log.warn === "function") log.warn(`customers-sync (${app}): Übernahme fehlgeschlagen: ${state.lastError}`);
      }
      await safePull("start");
      if (!timer) {
        timer = setInterval(() => { safePull("timer"); }, intervalMs);
        // unref(): der Timer darf den Prozess nicht am Leben halten (Tests, Shutdown).
        if (typeof timer.unref === "function") timer.unref();
      }
      return this.status();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },

    // Vor jeder Kundenliste aufrufen: holt nach, wenn der letzte Abgleich älter als freshMs ist.
    async ensureFresh() {
      if (Date.now() - state.lastPullAt <= freshMs) return false;
      await safePull("ensureFresh");
      return true;
    },

    // Vor jedem Zugriff auf listContacts() aufrufen, der nicht auf den Start warten kann: holt den
    // vollstaendigen Kontaktbestand nach, falls der erste Abgleich noch nicht gelang. Wirft nie.
    async ensureContacts() {
      if (state.contactsLoaded) return true;
      // Ein laufender Abgleich (z. B. der Start) wird abgewartet; sonst hoechstens alle 10 s ein
      // neuer Versuch, damit ein stehender Kundenstamm nicht jede Anfrage um den Timeout bremst.
      if (!running) {
        if (Date.now() - state.lastContactAttempt < CONTACTS_RETRY_MS) return false;
        state.lastContactAttempt = Date.now();
      }
      await safePull("ensureContacts");
      return state.contactsLoaded;
    },

    pull,
    adopt,

    // Anlegen geht IMMER zuerst zentral. Ist der Dienst weg, wirft das — keine stillen lokalen
    // Kunden mehr. Bei einer Namensdublette wirft es einen Fehler mit status 409 und `existing`.
    async create({ name, actor } = {}) {
      const data = await call("POST", "/api/internal/customers", { body: { name }, actor });
      const c = data.customer;
      const existingLocal = await adapter.findByCentralId(c.id);
      if (existingLocal) return adapter.update(existingLocal.id, { name: c.name, number: c.number || null, active: 1, central_version: c.version });
      return adapter.insert({ name: c.name, central_id: c.id, number: c.number || null, active: 1, central_version: c.version });
    },

    async rename(localId, name, actor) {
      const local = await adapter.findByLocalId(localId);
      if (!local) throw new Error("Kunde nicht gefunden");
      if (!local.central_id) throw new CustomersUnavailableError("Kunde ist noch nicht im Kundenstamm übernommen");
      const data = await call("PUT", `/api/internal/customers/${encodeURIComponent(local.central_id)}`, { body: { name }, actor });
      const c = data.customer;
      return adapter.update(local.id, { name: c.name, number: c.number || null, central_version: c.version });
    },

    async remove(localId, actor) {
      const local = await adapter.findByLocalId(localId);
      if (!local) throw new Error("Kunde nicht gefunden");
      if (!local.central_id) throw new CustomersUnavailableError("Kunde ist noch nicht im Kundenstamm übernommen");
      await call("DELETE", `/api/internal/customers/${encodeURIComponent(local.central_id)}`, { actor });
      return adapter.update(local.id, { active: 0 });
    },

    // Ansprechpartner hält die Bibliothek nur im Arbeitsspeicher — sie sind Beiwerk und keine
    // Fremdschlüssel; nach einem Neustart füllt der erste (vollständige) Pull sie wieder.
    listContacts(centralId) {
      return (state.contacts.get(centralId) || []).slice();
    },

    status() {
      return { lastPullAt: state.lastPullAt, lastError: state.lastError, version: state.version, reachable: state.reachable, contactsLoaded: state.contactsLoaded };
    },
  };
}

module.exports = { createCustomerSync, sqliteAdapter, pgAdapter, CustomersUnavailableError, UNAVAILABLE_MESSAGE, purgedIdsOf };
