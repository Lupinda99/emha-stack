// Richtlinien-Routen (Masterplan Kap. 58–62). Rechte, Audit und Nutzer kommen aus server.js herein —
// es gibt weiterhin genau eine Rechteprüfung und ein Audit.
//
// Soll-Vorgaben (Grundschutz, Paket G2, Migration 067) hängen an denselben Ebenen: PUT nimmt neben
// `settings` optional `rules` an ({ <Regelart>: { active, severity, config } }, vollständig für diese
// Ebene — eine fehlende Regelart ist „geerbt“). Ohne `rules` bleiben die Vorgaben unberührt. Beides
// in EINER Transaktion; leer wird eine Ebene (außer Global) erst ohne Einstellungen UND ohne Vorgaben.
const policies = require("./policies");
const policyStore = require("./policy-store");
const compliance = require("../lib/compliance");
const signing = require("../lib/signing");
const { scopeOf, allows, unrestricted } = require("../lib/rmm-scope");

function register(app, { pool, requirePermission, logAudit, currentUser, onPolicyChanged = null, onRulesChanged = null }) {
  const intId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

  // Katalog für die Oberfläche: Einstellungen mit Typ, Grenzen, Standard, Gruppen; dazu die Regelarten
  // der Soll-Vorgaben mit Feldern, Gruppen, Schwere-Wörtern und der Vorlage Grundschutz.
  function catalog() {
    return {
      settings: policies.SETTINGS, roles: policies.ROLES, scopes: policies.SCOPES, scopeLabels: policies.SCOPE_LABELS,
      templates: policies.POLICY_TEMPLATES,
      ruleKinds: compliance.RULE_KINDS, ruleGroups: compliance.GROUPS, ruleTemplates: compliance.TEMPLATES,
      severityLabels: compliance.SEVERITY_LABELS, appliesTo: compliance.APPLIES_TO,
    };
  }

  // Signierter Mindestmodus der Vertrauensliste (Review M3, lib/signing.js trustMinMode): Agenten ab 2.8 prüfen
  // mindestens so streng, egal was die Richtlinie sagt. Für die Anzeige: ein Lesefehler zeigt „aus“.
  async function signingMinForDisplay() {
    try {
      return await signing.trustMinMode(pool);
    } catch (err) {
      console.error("Richtlinien: Mindestmodus der Vertrauensliste nicht lesbar:", err.message);
      return "off";
    }
  }
  // Katalog mit Hinweis am Feld „Signierte Befehle“, wenn die Liste einen Mindestmodus setzt: schwächere
  // Werte heißen „wirkt nicht“, die Hilfe nennt den Mindestmodus. SETTINGS selbst bleibt unverändert.
  function catalogWith(minMode) {
    const c = catalog();
    if (!signing.MODES.includes(minMode) || minMode === "off") return { ...c, signingMinMode: "off" };
    const def = policies.SETTINGS.signedCommands;
    const word = signing.MODE_WORDS[minMode];
    const valueLabels = { ...def.valueLabels };
    for (const v of def.values) {
      if (signing.MODE_RANK[v] < signing.MODE_RANK[minMode]) valueLabels[v] = `${def.valueLabels[v]} — wirkt nicht (Vertrauensliste: mindestens „${word}“)`;
    }
    return {
      ...c, signingMinMode: minMode,
      settings: { ...c.settings, signedCommands: { ...def, valueLabels,
        help: `${def.help} Die offline signierte Vertrauensliste verlangt mindestens „${word}“ — das gilt auf allen Agenten ab 2.8; schwächere Werte nimmt doku nicht an.` } },
    };
  }

  // Soll-Vorgaben einer Ebene angleichen: anlegen, ändern, entfernen. Liefert die Änderungen fürs Audit.
  async function applyRules(client, policyId, existing, wanted, actor) {
    const changes = [];
    const have = new Map(existing.map((r) => [r.kind, r]));
    for (const kind of compliance.KINDS) {
      const cur = have.get(kind);
      const want = wanted[kind];
      if (!want && !cur) continue;
      if (!want) {
        await client.query(`DELETE FROM rmm_policy_rules WHERE id = $1`, [cur.id]);
        changes.push({ kind, before: cur, after: null });
        continue;
      }
      const same = cur && cur.active === want.active && cur.severity === want.severity && JSON.stringify(cur.config) === JSON.stringify(want.config);
      if (same) continue;
      if (cur) {
        await client.query(
          `UPDATE rmm_policy_rules SET config = $2::jsonb, severity = $3, active = $4, updated_by = $5, updated_at = now() WHERE id = $1`,
          [cur.id, JSON.stringify(want.config), want.severity, want.active, actor]);
      } else {
        await client.query(
          `INSERT INTO rmm_policy_rules (policy_id, kind, config, severity, active, updated_by) VALUES ($1, $2, $3::jsonb, $4, $5, $6)`,
          [policyId, kind, JSON.stringify(want.config), want.severity, want.active, actor]);
      }
      changes.push({ kind, before: cur || null, after: want });
    }
    return changes;
  }

  // „Verbotene Software: an, hoch (TeamViewer*, AnyDesk*) → aus“ — lesbar fürs Kundenprotokoll.
  function ruleStateText(r) {
    if (!r) return "geerbt";
    if (!r.active) return "aus";
    return `an, ${compliance.SEVERITY_LABELS[r.severity] || r.severity} (${compliance.ruleText(r.kind, r.config)})`;
  }

  // Aus dem Request die Ebene lesen und prüfen. Liefert {scope, ref, where, values} oder {error}.
  function layerRef(body) {
    const scope = String(body?.scope || "");
    if (!policies.SCOPES.includes(scope)) return { error: "Unbekannte Ebene." };
    if (scope === "global") return { scope, col: null, value: null };
    if (scope === "role") {
      const role = String(body.role || "");
      if (!policies.ROLES[role]) return { error: "Unbekannte Geräterolle." };
      return { scope, col: "role", value: role };
    }
    const map = { customer: ["customer_id", "customerId"], location: ["location_id", "locationId"], device: ["general_device_id", "deviceId"] };
    const [col, key] = map[scope];
    const id = intId(body[key]);
    if (!id) return { error: `${key} fehlt.` };
    return { scope, col, value: id };
  }

  function whereFor(ref) {
    if (!ref.col) return { sql: "scope = 'global'", params: [] };
    return { sql: `scope = $1 AND ${ref.col} = $2`, params: [ref.scope, ref.value] };
  }

  // Kunde einer Ebene — fürs Audit (damit die Änderung im Kundenprotokoll auftaucht) und für die
  // Prüfung, dass es den Bezug überhaupt gibt.
  async function customerOf(ref) {
    if (ref.scope === "customer") {
      const r = await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [ref.value]);
      return r.rows[0] ? { id: r.rows[0].id, label: `Kunde ${r.rows[0].name}` } : null;
    }
    if (ref.scope === "location") {
      const r = await pool.query(
        `SELECT l.customer_id AS id, l.name FROM locations l JOIN customers c ON c.id = l.customer_id AND c.deleted_at IS NULL WHERE l.id = $1`,
        [ref.value]);
      return r.rows[0] ? { id: r.rows[0].id, label: `Standort ${r.rows[0].name}` } : null;
    }
    if (ref.scope === "device") {
      const r = await pool.query(
        `SELECT d.customer_id AS id, d.name FROM general_devices d JOIN customers c ON c.id = d.customer_id AND c.deleted_at IS NULL WHERE d.id = $1`,
        [ref.value]);
      return r.rows[0] ? { id: r.rows[0].id, label: `Gerät ${r.rows[0].name}` } : null;
    }
    if (ref.scope === "role") return { id: undefined, label: `Geräterolle ${policies.ROLES[ref.value]}` };
    return { id: undefined, label: policies.SCOPE_LABELS.global };
  }

  app.get("/api/rmm/policies", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    // Optional auf einen Kunden eingeschränkt: seine Ebene, die seiner Standorte und Geräte, dazu
    // Global und alle Rollen (die gelten für ihn mit).
    const customerId = intId(req.query.customerId);
    // Kundenkreis: Global und Rollen (gelten für alle) plus Ebenen sichtbarer Kunden (auch über Standort/Gerät).
    const sc = scopeOf(req);
    const own = unrestricted(sc, "richtlinien-alle") ? "TRUE" : `(${sc.sql("p.customer_id")} OR ${sc.sql("l.customer_id")} OR ${sc.sql("d.customer_id")})`;
    const { rows } = await pool.query(
      `SELECT p.*, c.name AS customer_name, l.name AS location_name, d.name AS device_name,
              COALESCE(p.customer_id, l.customer_id, d.customer_id) AS owner_customer_id,
              (SELECT COALESCE(json_agg(json_build_object('id', r.id, 'kind', r.kind, 'config', r.config, 'severity', r.severity,
                                                          'active', r.active, 'updated_by', r.updated_by, 'updated_at', r.updated_at) ORDER BY r.kind), '[]'::json)
                 FROM rmm_policy_rules r WHERE r.policy_id = p.id) AS rules
         FROM rmm_policies p
         LEFT JOIN customers c ON c.id = p.customer_id
         LEFT JOIN locations l ON l.id = p.location_id
         LEFT JOIN general_devices d ON d.id = p.general_device_id
        WHERE ($1::int IS NULL OR p.scope IN ('global', 'role') OR COALESCE(p.customer_id, l.customer_id, d.customer_id) = $1)
          AND (p.scope IN ('global', 'role') OR ${own})
        ORDER BY array_position(ARRAY['global','role','customer','location','device'], p.scope), p.role, c.name, l.name, d.name`,
      [customerId]
    );
    res.json({ items: rows, ...catalogWith(await signingMinForDisplay()) });
  });

  app.put("/api/rmm/policies", async (req, res) => {
    if (!requirePermission(req, res, "rmm.policies.edit")) return;
    const ref = layerRef(req.body);
    if (ref.error) return res.status(400).json({ error: ref.error });
    const checked = policies.validateLayer(req.body?.settings);
    if (checked.error) return res.status(400).json({ error: checked.error });
    // Soll-Vorgaben: eigener, ablehnender Schritt vor dem Speichern (Muster, Listen, Zahlenbereiche).
    let wantRules = null;
    if (req.body && req.body.rules !== undefined) {
      const r = compliance.validateRules(req.body.rules);
      if (r.error) return res.status(400).json({ error: r.error });
      wantRules = r.rules;
    }
    const owner = await customerOf(ref);
    // Kundenkreis: fremder Bezug wie ein unbekannter; Global/Rolle (wirkt auf alle Kunden) nur Unbeschränkte.
    if (!owner || !allows(scopeOf(req), owner.id)) return res.status(404).json({ error: "Bezug nicht gefunden." });

    const w = whereFor(ref);
    const after = checked.settings;
    const actor = currentUser(req);
    // Signierte Befehle (Paket H2, Format §5): „erzwingen" nur mit mindestens zwei aktiven Schlüsseln in
    // der hochgeladenen Vertrauensliste (Zweitschlüssel-Prinzip, keine Notfall-Umgehung) — sonst sperrt
    // ein verlorener Schlüssel den Betrieb. Gilt beim Einschalten; eine Ebene, die schon erzwingt, bleibt.
    // Review M3: unter den signierten Mindestmodus der Vertrauensliste lässt sich nicht herabsetzen — die
    // Agenten ignorierten den Wert ohnehin; abgelehnt nur, wenn sich der Wert ändert.
    if (after.signedCommands !== undefined) {
      const prevRow = (await pool.query(`SELECT settings FROM rmm_policies WHERE ${w.sql}`, w.params)).rows[0];
      const prevMode = prevRow && prevRow.settings ? prevRow.settings.signedCommands : undefined;
      if (after.signedCommands === "enforce" && prevMode !== "enforce") {
        const active = await signing.enforceKeyCount(pool);
        if (active < 2) {
          return res.status(400).json({
            error: `„Signierte Befehle: erzwingen“ braucht mindestens zwei aktive Schlüssel in der hochgeladenen Vertrauensliste (jetzt: ${active}). Zweiten Schlüssel registrieren (RMM › RMM-Einstellungen › Erweitert › Signierschlüssel), Liste neu signieren und hochladen — oder zunächst „warnen“ wählen.`,
            field: "signedCommands", activeKeys: active,
          });
        }
      }
      const minMode = await signing.trustMinMode(pool);
      if (after.signedCommands !== prevMode && signing.MODE_RANK[after.signedCommands] < signing.MODE_RANK[minMode]) {
        const word = (m) => signing.MODE_WORDS[m] || m;
        return res.status(400).json({
          error: `„Signierte Befehle: ${word(after.signedCommands)}“ wirkt nicht: die offline signierte Vertrauensliste verlangt mindestens „${word(minMode)}“ — die Agenten ab 2.8 prüfen so streng, egal was die Richtlinie sagt. „${word(minMode)}“ wählen oder das Feld leer lassen (geerbt). Senken geht nur mit einer neu signierten Liste (RMM › RMM-Einstellungen › Erweitert › Signierschlüssel).`,
          field: "signedCommands", minMode,
        });
      }
    }
    let before = {};
    let ruleChanges = [];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const prev = (await client.query(`SELECT id, settings FROM rmm_policies WHERE ${w.sql} FOR UPDATE`, w.params)).rows[0];
      before = prev ? prev.settings : {};
      const existing = prev ? (await client.query(`SELECT * FROM rmm_policy_rules WHERE policy_id = $1`, [prev.id])).rows : [];
      const rulesLeft = wantRules ? Object.keys(wantRules).length : existing.length;
      let policyId = prev ? prev.id : null;
      // Leere Ebene (außer Global) = Zeile weg — aber erst ohne Einstellungen UND ohne Soll-Vorgaben.
      if (ref.scope !== "global" && Object.keys(after).length === 0 && rulesLeft === 0) {
        if (prev) await client.query(`DELETE FROM rmm_policies WHERE id = $1`, [prev.id]);
        if (wantRules) ruleChanges = existing.map((r) => ({ kind: r.kind, before: r, after: null }));
        policyId = null;
      } else if (prev) {
        await client.query(`UPDATE rmm_policies SET settings = $2::jsonb, updated_by = $3, updated_at = now() WHERE id = $1`,
          [prev.id, JSON.stringify(after), actor]);
      } else {
        const cols = ["scope", "settings", "updated_by"];
        const vals = [ref.scope, JSON.stringify(after), actor];
        if (ref.col) { cols.push(ref.col); vals.push(ref.value); }
        policyId = (await client.query(
          `INSERT INTO rmm_policies (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
          vals
        )).rows[0].id;
      }
      if (wantRules && policyId) ruleChanges = await applyRules(client, policyId, existing, wantRules, actor);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    // Audit: nur was sich geändert hat, lesbar.
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    const changes = keys
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
      .map((k) => `${policies.SETTINGS[k]?.label || k}: ${before[k] === undefined ? "geerbt" : JSON.stringify(before[k])} → ${after[k] === undefined ? "geerbt" : JSON.stringify(after[k])}`);
    const ruleLines = ruleChanges.map((c) => `Soll-Vorgabe ${compliance.RULE_KINDS[c.kind].label}: ${ruleStateText(c.before)} → ${ruleStateText(c.after && { kind: c.kind, ...c.after })}`);
    if (changes.length || ruleLines.length) {
      await logAudit(pool, {
        customerId: owner.id, entityType: "rmm_policies", entityName: owner.label, action: "updated",
        detail: [...changes, ...ruleLines].join("; ").slice(0, 2000), actor,
      });
    }
    // Verschärfte Richtlinie entzieht laufende Fernsteuerungs-Rechte (remote-routes.js revokeByPolicy).
    if (changes.length && onPolicyChanged) onPolicyChanged(actor);
    // Geänderte Soll-Vorgaben: Abgleich im Hintergrund (lib/compliance-store.js) — die Antwort wartet nicht.
    if (ruleLines.length && onRulesChanged) onRulesChanged({ scope: ref.scope, customerId: owner.id || null, actor });
    res.json({ ok: true, changed: changes.length + ruleLines.length });
  });

  // Effektive Richtlinie eines Geräts oder Agenten, mit Herkunft je Einstellung (Kap. 60:
  // "Inherited" / "Overridden").
  app.get("/api/rmm/policies/effective", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    const agentId = intId(req.query.agentId);
    const deviceId = intId(req.query.deviceId);
    let agent = null;
    // Kundenkreis: Agent oder Gerät eines fremden Kunden ist „nicht gefunden".
    const sc = scopeOf(req);
    if (agentId) {
      agent = (await pool.query(`SELECT * FROM rmm_agents WHERE id = $1 AND ${sc.sql("customer_id")}`, [agentId])).rows[0];
    } else if (deviceId) {
      agent = (await pool.query(
        `SELECT * FROM rmm_agents WHERE general_device_id = $1 AND status <> 'revoked' AND ${sc.sql("customer_id")} ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`,
        [deviceId])).rows[0];
      if (!agent) {
        // Gerät ohne Agent: trotzdem rechnen (was würde gelten, wenn hier einer installiert wird).
        const d = (await pool.query(`SELECT id, customer_id, location_id, os, geraetetyp FROM general_devices WHERE id = $1 AND ${sc.sql("customer_id")}`, [deviceId])).rows[0];
        if (!d) return res.status(404).json({ error: "Gerät nicht gefunden." });
        agent = { customer_id: d.customer_id, location_id: d.location_id, general_device_id: d.id, os: d.os, device_type: d.geraetetyp };
      }
    }
    if (!agent) return res.status(404).json({ error: "Agent oder Gerät nicht gefunden." });
    const eff = await policyStore.effectiveForAgent(pool, agent);
    // Soll-Vorgaben je Ebene (für „geerbt von …“ im Editor) — nur hier geladen, nicht im Herzschlag-Pfad.
    const layerIds = eff.layers.map((l) => l.id);
    const ruleRows = layerIds.length
      ? (await pool.query(`SELECT id, policy_id, kind, config, severity, active FROM rmm_policy_rules WHERE policy_id = ANY($1::int[]) ORDER BY kind`, [layerIds])).rows
      : [];
    const layers = eff.layers.map((l) => ({ ...l, rules: ruleRows.filter((r) => r.policy_id === l.id).map(({ policy_id: _p, ...r }) => r) }));
    // Wirksamer Signaturmodus (Review M3): verlangt die Vertrauensliste mehr als die Richtlinie, gilt ihr
    // Mindestmodus — mit der Liste als Herkunft („Woher“).
    const minMode = await signingMinForDisplay();
    const values = { ...eff.values };
    const sources = { ...eff.sources };
    if (signing.MODE_RANK[minMode] > signing.MODE_RANK[signing.modeOf(eff)]) {
      values.signedCommands = minMode;
      sources.signedCommands = { scope: "trustlist", label: "Vertrauensliste (Mindestmodus, offline signiert)" };
    }
    res.json({
      role: eff.role, explicitRole: agent.role || "", detectedRole: agent.detected_role || "",
      values, sources, layers,
      agentId: agent.id || null, customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id,
      ...catalogWith(minMode),
    });
  });

  // Rolle eines Agenten ausdrücklich setzen (leer = wieder ableiten).
  app.put("/api/agents/:id/role", async (req, res) => {
    if (!requirePermission(req, res, "rmm.policies.edit")) return;
    const agentId = intId(req.params.id);
    if (!agentId) return res.status(404).json({ error: "Agent nicht gefunden." });
    const role = String(req.body?.role || "");
    if (role && !policies.ROLES[role]) return res.status(400).json({ error: "Unbekannte Geräterolle." });
    const { rows } = await pool.query(
      `UPDATE rmm_agents SET role = $1 WHERE id = $2 AND ${scopeOf(req).sql("customer_id")} RETURNING customer_id, hostname, general_device_id`,
      [role, agentId]
    );
    if (!rows[0]) return res.status(404).json({ error: "Agent nicht gefunden." });
    await logAudit(pool, {
      customerId: rows[0].customer_id, entityType: "rmm_agents", entityName: rows[0].hostname, action: "role-set",
      agentId, deviceId: rows[0].general_device_id || undefined,
      detail: role ? `Geräterolle ausdrücklich: ${policies.ROLES[role]}` : "Geräterolle wieder automatisch",
      actor: currentUser(req),
    });
    res.json({ ok: true });
  });
}

module.exports = { register };
