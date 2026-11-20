// Kunden-Starter: „Alles anlegen“ und Nacharbeit (Plan 2026-11-20-kunden-starter, Task 7;
// Ablauf: Spec-Abschnitt „Ablauf von ‚Alles anlegen‘“ und „Entscheidungen nach dem Builder-Check“).
//
// Reihenfolge von commit():
//   1. Rechte (doku.write; customers.anlegen über die Rechte-Abfrage; doku.secrets-edit, wenn der
//      Entwurf Geheimnisse trägt; rmm.enrollment.manage, wenn ein RMM-Paket gewünscht ist) → 403.
//   2. validateDraft → 422 mit errors, nichts wird geschrieben.
//   3. Kunde zentral: steht schon eine central_id im Entwurf, wird nichts mehr angelegt (Idempotenz
//      nach Abbruch). Sonst Übernehmen (interne PUT nur in leere Felder + status aktiv) oder
//      POST /api/internal/customers mit allen Stammdaten. central_id SOFORT in den Entwurf.
//   4. Lokale Cache-Zeile (wie der Abgleich sie anlegen würde) → local_customer_id in den Entwurf.
//   5. doku-Teil in EINER Transaktion; in derselben Transaktion wird der Entwurf auf „nacharbeit“
//      gestellt und seine Geheimnisse gelöscht (secrets_enc = NULL). Erst danach Ereignisse.
//   6. Nebendienste einzeln (SIDE_SERVICES unten), Fehler brechen nichts ab: Punkt „fehler“,
//      „Erneut versuchen“ über retry(key), bewusstes Verwerfen über dismiss(key).
//   7. Sind alle Punkte ok oder verworfen, wird der Entwurf gelöscht.
//
// Nie im Klartext in Ergebnis, Verlauf oder Antwort: Geheimnisse und der Enrollment-Token.
"use strict";

const { validateDraft } = require("./starter-validate");
const { commitDokuPart } = require("./starter-commit");
const enrollmentRoutes = require("./enrollment-routes");
const { STARTER_FIELDS } = require("../public/starter-fields");

const DETAIL = "Kunden-Starter";

const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  Object.assign(err, extra);
  return err;
}

// --- Abbildung Entwurf → Kundenstamm ------------------------------------------------------------

const vertragField = (key) => STARTER_FIELDS.find((s) => s.key === "vertrag").fields.find((f) => f.key === key);
const optionOf = (key, value) => (vertragField(key).options || []).find((o) => o.value === value && o.value !== "") || null;

function firmenStandort(payload) {
  return list(payload.standorte).map(obj).find((s) => s.firmenadresse === true || s.firmenadresse === "true") || null;
}

// Stammdaten für den Kundenstamm (Feldnamen wie customers/lib/validate.js validateCustomer).
// Die Debitorennummer hat dort kein eigenes Feld und landet als Zeile in den Notizen.
function centralFields(payload) {
  const k = obj(payload.kunde);
  const adr = obj(firmenStandort(payload));
  const notes = [str(k.notizen), str(k.debitorennummer) ? `Debitorennummer: ${str(k.debitorennummer)}` : ""].filter(Boolean).join("\n");
  const out = {
    name: str(k.name),
    shortName: str(k.kurzname),
    industry: str(k.branche),
    status: str(k.status) === "interessent" ? "interessent" : "aktiv",
    phone: str(k.telefon),
    email: str(k.email),
    website: str(k.website),
    notes,
    street: str(adr.strasse),
    zip: str(adr.plz),
    city: str(adr.ort),
  };
  for (const key of Object.keys(out)) if (out[key] === "") delete out[key];
  return out;
}

// Übernehmen: nur Felder, die im Kundenstamm leer sind, plus status aktiv. Name nie.
function takeoverPatch(payload, current) {
  const wanted = centralFields(payload);
  const patch = {};
  for (const [key, value] of Object.entries(wanted)) {
    if (key === "name" || key === "status") continue;
    if (str(current[key]) === "") patch[key] = value;
  }
  patch.status = "aktiv";
  return patch;
}

function hostOf(website) {
  const s = str(website).toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0].replace(/:\d+$/, "");
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : "";
}

function mailDomainOf(payload) {
  const emails = [str(obj(payload.kunde).email), ...list(payload.kontakte).map((c) => str(obj(c).email))];
  for (const e of emails) {
    const d = e.includes("@") ? hostOf(e.split("@").pop()) : "";
    if (d) return d;
  }
  return "";
}

const contactRows = (payload) => list(payload.kontakte).map(obj).filter((c) => str(c.name));
const wantsPortal = (c) => ["all", "own"].includes(str(c.portal)) && str(c.email);
const hasSecrets = (secrets) => Object.values(obj(secrets)).some((v) => str(v));

// --- Nebendienste ---------------------------------------------------------------------------------
//
// EINE Tabelle je Punkt: Ziel-App, Methode, Pfad und Rumpf. Pfade relativ — serviceFetch löst sie über
// <APP>_URL (CUSTOMERS_URL, TICKETS_URL, STATUS_URL) auf. `plan(ctx)` liefert null, wenn der Punkt für
// diesen Entwurf nicht anfällt; `calls` sind die Dienstaufrufe (alle müssen gelingen), `done` baut aus
// den Antworten Meldung und Link. enrollment und einladungen sind lokal (kein Dienstaufruf).
const SIDE_SERVICES = {
  kontakte: {
    label: "Ansprechpartner im Kundenstamm",
    plan: (ctx) => {
      const rows = contactRows(ctx.payload);
      if (!rows.length) return null;
      // Portal-Zugang setzt der Kundenstamm auf dieser Route immer auf „none“ (Spec, Entscheidung 2).
      const contacts = rows.map((c) => ({ name: str(c.name), email: str(c.email), role: str(c.rolle), phone: str(c.telefon), mobile: "" }));
      return { calls: [{ app: "customers", method: "POST", path: `/api/internal/customers/${encodeURIComponent(ctx.centralId)}/contacts`, body: { contacts } }] };
    },
    done: (ctx, [data]) => ({
      message: `${list(data.contacts).length} angelegt`,
      link: ctx.links.customer,
      data: { contacts: list(data.contacts).map((c) => ({ id: c.id, email: str(c.email).toLowerCase(), name: c.name })) },
    }),
  },
  gruppe: {
    label: "Kundengruppe",
    plan: (ctx) => {
      const g = str(obj(ctx.payload.vertrag).gruppe);
      return g ? { calls: [{ app: "customers", method: "PUT", path: `/api/internal/customers/${encodeURIComponent(ctx.centralId)}/groups`, body: { groupIds: [g] } }] } : null;
    },
    done: (ctx) => ({ message: "zugeordnet", link: ctx.links.customer }),
  },
  vertrag: {
    label: "Vertrag in tickets",
    plan: (ctx) => {
      const v = obj(ctx.payload.vertrag);
      const option = optionOf("vertrag", str(v.vertrag));
      if (!option) return null;
      const sla = optionOf("sla", str(v.sla));
      const body = { customerCentralId: ctx.centralId, name: option.label, kind: option.kind };
      if (sla && sla.responseHours) body.slaResponseHours = sla.responseHours;
      if (sla && sla.resolveHours) body.slaResolveHours = sla.resolveHours;
      if (option.kind === "stundenpaket") body.hoursIncluded = Number(v.stunden);
      return { calls: [{ app: "tickets", method: "POST", path: "/api/internal/contracts", body }] };
    },
    done: (ctx, [data]) => ({ message: "angelegt", link: ctx.links.tickets, data: { id: data.id ?? null } }),
  },
  monitore: {
    label: "Überwachung in status",
    plan: (ctx) => {
      if (obj(ctx.payload.vertrag).monitore !== true) return null;
      const website = hostOf(obj(ctx.payload.kunde).website);
      const mail = mailDomainOf(ctx.payload);
      const calls = [];
      if (website) calls.push({ app: "status", method: "POST", path: "/api/internal/monitors/from-lookup", body: { type: "ssl", host: website, customerCentralId: ctx.centralId } });
      if (mail) calls.push({ app: "status", method: "POST", path: "/api/internal/monitors/from-lookup", body: { type: "emailsec", host: mail, customerCentralId: ctx.centralId } });
      return calls.length ? { calls } : null;
    },
    done: (ctx, responses) => ({ message: `${responses.length} Monitor${responses.length === 1 ? "" : "e"}`, link: ctx.links.status }),
  },
  enrollment: {
    label: "RMM-Installationspaket",
    local: true,
    permission: "rmm.enrollment.manage",
    plan: (ctx) => (obj(ctx.payload.vertrag).rmmPaket === true ? {} : null),
  },
  einladungen: {
    label: "Portal-Einladungen",
    local: true,
    plan: (ctx) => (ctx.payload.einladungen === true && contactRows(ctx.payload).some(wantsPortal) ? {} : null),
  },
};
const ORDER = Object.keys(SIDE_SERVICES);

// Antwort eines Nebendienstes deuten: 409 heißt hier „Ziel-App kennt den Kunden noch nicht“
// (Sync-Verzug, Task 6) — das ist Nacharbeit mit „Erneut versuchen“, kein Programmfehler.
async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

function createStarterRun(deps) {
  const { pool, currentUser, hasPermission, logAudit } = deps;
  const serviceAuth = deps.serviceAuth || require("@emha/stack-core/service-auth");
  const domain = () => deps.DOMAIN || "localhost";
  const running = new Set();

  // „Kunden anlegen“ ist ein Recht des Kundenstamms — doku fragt es über den Rechte-Katalog ab.
  async function centralPermission(req, key) {
    if (typeof deps.hasCentralPermission === "function") return deps.hasCentralPermission(req, key);
    const perms = typeof deps.getPermissions === "function" ? deps.getPermissions(req) : null;
    if (perms && perms.isAdmin) return true;
    const stackPerms = deps.stackPerms || require("@emha/stack-core/stack-perms");
    const answer = req.rolePerms || await stackPerms.permissionsFor(deps.headerUtf8 ? deps.headerUtf8(req, "X-Authentik-Username") : currentUser(req));
    return !!answer && answer.permissions instanceof Set && answer.permissions.has(key);
  }

  async function service(call, actor) {
    const headers = { "content-type": "application/json", accept: "application/json" };
    if (actor) headers["X-Actor"] = String(actor).slice(0, 150);
    let res;
    try {
      res = await serviceAuth.serviceFetch(call.app, call.path, {
        method: call.method,
        headers,
        body: call.body === undefined ? undefined : JSON.stringify(call.body),
        iss: "doku",
        fetch: deps.serviceFetchImpl,
        timeoutMs: 10000,
      });
    } catch {
      return { ok: false, status: 0, data: {} };
    }
    return { ok: res.ok, status: res.status, data: await readJson(res) };
  }

  // Ziele in den anderen Apps: tickets #/contracts (Serviceverträge), status #/monitors?customer=<zentral>,
  // doku #/kunden/<lokal>/rmm (RMM-Einstellungen des Kunden mit den Installationspaketen).
  function links(centralId, localId) {
    const d = domain();
    const customer = `https://customers.${d}/#/kunden/${encodeURIComponent(centralId)}`;
    return {
      customer,
      tickets: `https://tickets.${d}/#/contracts`,
      status: `https://status.${d}/#/monitors?customer=${encodeURIComponent(centralId)}`,
      doku: `https://doku.${d}/#/kunden/${encodeURIComponent(localId)}/rmm`,
    };
  }

  // --- Rechte je Abschnitt ----------------------------------------------------------------------
  async function missingPermission(req, payload, secrets) {
    if (!hasPermission(req, "doku.write")) return { permission: "doku.write", section: "alle" };
    if (!(await centralPermission(req, "customers.anlegen"))) return { permission: "customers.anlegen", section: "kunde" };
    // writeDokuPart umgeht denySecretChange — das Recht „Passwörter ändern“ deshalb hier.
    if (hasSecrets(secrets) && !hasPermission(req, "doku.secrets-edit")) return { permission: "doku.secrets-edit", section: "zugaenge" };
    if (obj(payload.vertrag).rmmPaket === true && !hasPermission(req, "rmm.enrollment.manage")) return { permission: "rmm.enrollment.manage", section: "vertrag" };
    return null;
  }

  // --- Kunde zentral + lokale Zeile ---------------------------------------------------------------
  async function createCentral(payload, actor) {
    const takeover = str(payload.uebernehmen);
    if (takeover) {
      const got = await service({ app: "customers", method: "GET", path: `/api/internal/customers/${encodeURIComponent(takeover)}` }, actor);
      if (got.status === 404 || got.status === 410) throw httpError(409, "Der Kunde zum Übernehmen steht im Kundenstamm nicht (mehr) bereit.", { path: "uebernehmen" });
      if (!got.ok) throw httpError(503, "Kundenstamm nicht erreichbar — bitte gleich erneut versuchen.");
      const put = await service({ app: "customers", method: "PUT", path: `/api/internal/customers/${encodeURIComponent(takeover)}`, body: takeoverPatch(payload, obj(got.data.customer)) }, actor);
      if (!put.ok) throw httpError(put.status && put.status < 500 ? 400 : 503, put.data.error || "Kundenstamm nicht erreichbar — bitte gleich erneut versuchen.", { path: "kunde" });
      return obj(put.data.customer);
    }
    const res = await service({ app: "customers", method: "POST", path: "/api/internal/customers", body: centralFields(payload) }, actor);
    if (res.status === 409) throw httpError(409, res.data.error || "Ein Kunde mit diesem Namen existiert schon.", { path: "kunde.name", existing: res.data.existing || null });
    if (res.status >= 400 && res.status < 500) throw httpError(400, res.data.error || "Der Kundenstamm hat die Stammdaten abgelehnt.", { path: "kunde" });
    if (!res.ok || !obj(res.data.customer).id) throw httpError(503, "Kundenstamm nicht erreichbar — bitte gleich erneut versuchen.");
    return res.data.customer;
  }

  // Lokale Cache-Zeile so, wie der Abgleich (customers-sync pull) sie anlegen würde.
  async function ensureLocal(central) {
    const find = async () => (await pool.query(`SELECT id, name, number FROM customers WHERE central_id = $1 AND deleted_at IS NULL`, [central.id])).rows[0];
    let row = await find();
    if (row) return row;
    try {
      const unlinked = (await pool.query(
        `UPDATE customers SET central_id = $1, number = $2, active = true, central_version = $3
          WHERE id = (SELECT id FROM customers WHERE central_id IS NULL AND deleted_at IS NULL AND lower(trim(name)) = lower(trim($4)) LIMIT 1)
          RETURNING id, name, number`,
        [central.id, central.number || null, central.version || null, central.name]
      )).rows[0];
      if (unlinked) return unlinked;
      row = (await pool.query(
        `INSERT INTO customers (name, central_id, number, active, central_version) VALUES ($1, $2, $3, true, $4) RETURNING id, name, number`,
        [central.name, central.id, central.number || null, central.version || null]
      )).rows[0];
    } catch (err) {
      // Der Hintergrund-Abgleich war schneller (eindeutige central_id) — dann ist das die Zeile.
      if (err && err.code === "23505") row = await find();
      if (!row) throw err;
    }
    return row;
  }

  // --- Nebendienste ausführen ----------------------------------------------------------------------
  async function runItem(key, ctx, previous) {
    const spec = SIDE_SERVICES[key];
    const base = { key, label: spec.label };
    if (key === "enrollment") return { ...base, ...(await runEnrollment(ctx)) };
    if (key === "einladungen") {
      const kontakte = ctx.items.find((i) => i.key === "kontakte");
      const created = kontakte && kontakte.state === "ok" ? list(obj(kontakte.data).contacts) : [];
      const wanted = new Set(contactRows(ctx.payload).filter(wantsPortal).map((c) => str(c.email).toLowerCase()));
      const ids = created.filter((c) => wanted.has(c.email)).map((c) => c.id);
      if (!ids.length) return { ...base, state: "fehler", message: "Erst die Ansprechpartner anlegen, dann einladen.", link: null };
      return { ...base, state: "offen", message: `${ids.length} Einladung${ids.length === 1 ? "" : "en"} im Kundenstamm verschicken`, link: `${ctx.links.customer}?einladen=${ids.map(encodeURIComponent).join(",")}` };
    }
    const plan = spec.plan(ctx);
    const responses = [];
    for (const call of plan.calls) {
      const res = await service(call, ctx.actor);
      if (!res.ok) {
        const message = res.status === 409
          ? "Die Ziel-App kennt den neuen Kunden noch nicht — in einer Minute erneut versuchen."
          : res.status === 0 || res.status >= 500
            ? "Dienst nicht erreichbar — erneut versuchen."
            : (str(res.data.error) || `Abgelehnt (${res.status})`).slice(0, 300);
        return { ...base, state: "fehler", message, link: null, ...(previous && previous.data ? { data: previous.data } : {}) };
      }
      responses.push(res.data);
    }
    return { ...base, state: "ok", link: null, ...spec.done(ctx, responses) };
  }

  async function runEnrollment(ctx) {
    try {
      const agentApi = deps.agentApi || require("../rmm/agent-api");
      const { encryptField, fieldAad } = require("../crypto-fields");
      const locationIds = list(ctx.result.locationIds);
      await enrollmentRoutes.createProfile(pool, { agentApi, encryptField, fieldAad, logAudit }, {
        customerId: ctx.localId,
        customerName: ctx.customerName,
        locationId: locationIds.length === 1 ? locationIds[0] : null,
        name: DETAIL,
        days: 30,
        actor: ctx.actor,
      });
      // Der Token steht nirgends im Ergebnis: das Paket wird in doku aus der verschlüsselten Kopie erzeugt.
      return { state: "ok", message: "Zugang 30 Tage gültig", link: ctx.links.doku };
    } catch (err) {
      console.error("Kunden-Starter, Enrollment:", err.message);
      return { state: "fehler", message: "Zugang konnte nicht ausgestellt werden — erneut versuchen.", link: null };
    }
  }

  function overall(items) {
    return items.every((i) => i.state === "ok" || i.state === "verworfen") ? "fertig" : "nacharbeit";
  }

  // Ergebnis speichern; ist alles erledigt, verschwindet der Entwurf.
  async function persist(draftId, result) {
    const status = overall(result.items);
    if (status === "fertig") await pool.query(`DELETE FROM starter_drafts WHERE id = $1`, [draftId]);
    else await pool.query(`UPDATE starter_drafts SET result = $1, updated_at = now() WHERE id = $2`, [JSON.stringify(result), draftId]);
    return status;
  }

  function response(status, result) {
    return { status, customer: result.customer, items: result.items.map(({ data, ...rest }) => rest) };
  }

  function contextFor(draft, result, actor) {
    const payload = obj(draft.payload);
    return {
      payload,
      actor,
      result,
      centralId: result.customer.centralId,
      localId: result.customer.localId,
      customerName: result.customer.name,
      links: links(result.customer.centralId, result.customer.localId),
      items: result.items,
    };
  }

  async function runSideServices(draft, result, actor, only) {
    const ctx = contextFor(draft, result, actor);
    for (const key of ORDER) {
      const existing = result.items.find((i) => i.key === key);
      if (!existing && !SIDE_SERVICES[key].plan(ctx)) continue;
      if (existing && (existing.state === "ok" || existing.state === "verworfen")) continue;
      if (only && key !== only) continue;
      const next = await runItem(key, ctx, existing);
      if (existing) Object.assign(existing, next);
      else result.items.push(next);
    }
    result.items.sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
    return result;
  }

  // --- öffentlich -------------------------------------------------------------------------------
  // Der Entwurf wurde vor dem Eintritt gelesen. Lief inzwischen ein anderer Aufruf zu Ende (zweiter Tab,
  // Doppelklick nach Netzabbruch), gelten dessen Stand, central_id und Ergebnis — nie der alte Lesestand.
  async function guarded(draft, fn) {
    if (running.has(draft.id)) throw httpError(409, "„Alles anlegen“ läuft für diesen Entwurf bereits.");
    running.add(draft.id);
    try {
      const now = (await pool.query(`SELECT status, central_id, local_customer_id, result FROM starter_drafts WHERE id = $1`, [draft.id])).rows[0];
      if (!now) throw httpError(409, "Dieser Entwurf ist schon angelegt und abgeschlossen.");
      Object.assign(draft, now);
      return await fn();
    } finally {
      running.delete(draft.id);
    }
  }

  async function commit(req, draft, secrets) {
    const actor = currentUser(req);
    const payload = obj(draft.payload);
    const denied = await missingPermission(req, payload, secrets);
    if (denied) throw httpError(403, "Dafür fehlt das Recht.", denied);
    return guarded(draft, async () => {
      // Bereits angelegt: dasselbe Ergebnis, offene Punkte laufen noch einmal.
      if (draft.status === "nacharbeit" && draft.result) {
        const result = await runSideServices(draft, draft.result, actor);
        return response(await persist(draft.id, result), result);
      }
      const checked = validateDraft(payload, secrets);
      if (checked.errors.length) throw httpError(422, "Der Entwurf hat noch Fehler.", { errors: checked.errors, warnings: checked.warnings });

      let centralId = draft.central_id;
      let number = null;
      if (!centralId) {
        const central = await createCentral(payload, actor);
        centralId = central.id;
        number = central.number || null;
        await pool.query(`UPDATE starter_drafts SET central_id = $1, updated_at = now() WHERE id = $2`, [centralId, draft.id]);
        const local = await ensureLocal(central);
        await pool.query(`UPDATE starter_drafts SET local_customer_id = $1 WHERE id = $2`, [local.id, draft.id]);
        await logAudit(pool, { customerId: local.id, customerName: local.name, entityType: "customer", entityName: local.name, action: str(payload.uebernehmen) ? "updated" : "created", detail: DETAIL, actor });
        draft.local_customer_id = local.id;
      }
      let local = draft.local_customer_id
        ? (await pool.query(`SELECT id, name, number FROM customers WHERE id = $1 AND deleted_at IS NULL`, [draft.local_customer_id])).rows[0]
        : null;
      if (!local) {
        // Abbruch zwischen zentraler Anlage und lokaler Zeile: die Zeile über den Abgleich holen.
        if (deps.sync && typeof deps.sync.pull === "function") await deps.sync.pull().catch(() => {});
        local = (await pool.query(`SELECT id, name, number FROM customers WHERE central_id = $1 AND deleted_at IS NULL`, [centralId])).rows[0];
        if (!local) throw httpError(503, "Der Kunde ist im Kundenstamm angelegt, aber hier noch nicht angekommen — bitte gleich erneut versuchen.");
        await pool.query(`UPDATE starter_drafts SET local_customer_id = $1 WHERE id = $2`, [local.id, draft.id]);
      }

      const result = { customer: { centralId, localId: local.id, number: number || local.number || null, name: local.name }, items: [], locationIds: [] };
      await commitDokuPart(pool, deps, { localCustomerId: local.id, customerName: local.name, payload, secrets, actor, req }, {
        beforeCommit: async (client, written) => {
          result.locationIds = written.locations.map((l) => l.id);
          const upd = await client.query(
            `UPDATE starter_drafts SET status = 'nacharbeit', secrets_enc = NULL, result = $1, version = version + 1, updated_at = now()
              WHERE id = $2 AND status = 'entwurf'`,
            [JSON.stringify(result), draft.id]
          );
          if (upd.rowCount !== 1) throw httpError(409, "Dieser Entwurf wurde inzwischen angelegt.");
        },
      });
      await runSideServices(draft, result, actor);
      return response(await persist(draft.id, result), result);
    });
  }

  // Punkt eines angelegten Entwurfs (nach dem frischen Lesen in guarded).
  function itemOf(draft, key) {
    if (draft.status !== "nacharbeit" || !draft.result) throw httpError(409, "Dieser Entwurf ist noch nicht angelegt.");
    const item = list(draft.result.items).find((i) => i.key === key);
    if (!item) throw httpError(404, "Diesen Punkt gibt es bei diesem Entwurf nicht.");
    return item;
  }

  async function retry(req, draft, key) {
    if (!SIDE_SERVICES[key]) throw httpError(404, "Unbekannter Punkt");
    if (!hasPermission(req, "doku.write")) throw httpError(403, "Dafür fehlt das Recht.", { permission: "doku.write" });
    const permission = SIDE_SERVICES[key].permission;
    if (permission && !hasPermission(req, permission)) throw httpError(403, "Dafür fehlt das Recht.", { permission });
    return guarded(draft, async () => {
      itemOf(draft, key);
      await runSideServices(draft, draft.result, currentUser(req), key);
      return response(await persist(draft.id, draft.result), draft.result);
    });
  }

  async function dismiss(req, draft, key) {
    if (!hasPermission(req, "doku.write")) throw httpError(403, "Dafür fehlt das Recht.", { permission: "doku.write" });
    return guarded(draft, async () => {
      const item = itemOf(draft, key);
      // „offen“ ist Handarbeit (Einladungen im Kundenstamm) — abhaken heißt erledigt, nicht verworfen.
      if (item.state === "offen") Object.assign(item, { state: "ok", message: `Erledigt (abgehakt von ${currentUser(req)})` });
      else if (item.state !== "ok") Object.assign(item, { state: "verworfen", message: `Verworfen von ${currentUser(req)}` });
      return response(await persist(draft.id, draft.result), draft.result);
    });
  }

  // Gibt es den Namen schon im Kundenstamm? Bewusst NICHT über POST …/match — das legt bei
  // fehlendem Treffer einen Kunden an. Der lokale Cache kennt jeden zentralen Kunden (Abgleich);
  // den Status (interessent/aktiv) liefert der Kundenstamm, ohne ihn bleibt er null.
  async function checkName(name, actor) {
    const wanted = str(name);
    if (!wanted) return { existing: null };
    if (deps.SERVICE_READY && deps.sync && typeof deps.sync.ensureFresh === "function") await deps.sync.ensureFresh().catch(() => {});
    const row = (await pool.query(
      `SELECT name, number, central_id FROM customers
        WHERE deleted_at IS NULL AND central_id IS NOT NULL AND lower(btrim(name)) = lower(btrim($1))
        ORDER BY active DESC NULLS LAST LIMIT 1`,
      [wanted]
    )).rows[0];
    if (!row) return { existing: null };
    const got = await service({ app: "customers", method: "GET", path: `/api/internal/customers/${encodeURIComponent(row.central_id)}` }, actor);
    const status = got.ok ? str(obj(got.data.customer).status) || null : null;
    return { existing: { id: row.central_id, name: row.name, number: row.number || null, status } };
  }

  const canCreateCustomer = (req) => centralPermission(req, "customers.anlegen");

  return { commit, retry, dismiss, checkName, canCreateCustomer };
}

module.exports = { createStarterRun, SIDE_SERVICES, centralFields, takeoverPatch, hostOf };
