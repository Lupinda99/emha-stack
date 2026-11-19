#!/usr/bin/env node
// Netz-Wächter (Paket netz, Stufe 1 — docs/betrieb/netze.md). Prüft docker-compose.yml (auf Wunsch
// mit Overlay-Dateien, zusammengeführt wie von docker compose) gegen scripts/netze/netzplan.json:
//   - Netze und ihre Eigenschaften (internal, extern, kein fester Name) wie im Plan,
//   - jeder Dienst hängt ausdrücklich in Netzen; eingeschränkte Netze haben genau ihre Mitglieder,
//   - geschützte Dienste (Postgres, Authentik, MeshCentral) erreicht nur, wer laut Plan darf,
//   - wer Postgres-Zugangsdaten hat, hängt im Postgres-Netz, und nur der,
//   - Postgres ohne Internet, alle anderen mit; nur Caddy veröffentlicht Ports,
//   - jede Kante der Kanten-Tabelle teilt ein Netz, und jede Kante, die der Code nennt (URL-Literale,
//     serviceFetch("app"), *_URL/PGHOST in compose, Caddyfile-Upstreams), steht in der Tabelle.
// Nur Node-Bordmittel; die Compose-Dateien liest scripts/netze/yaml.js.
//
//   node scripts/netze/pruefen.js [<datei> …]               docker-compose.yml (bzw. die Dateien) prüfen
//   docker compose [-f …] config --no-interpolate --format json \
//     | node scripts/netze/pruefen.js --compose-json - <datei> [<datei> …]
//                                                          Modell von docker compose prüfen und mit
//                                                          dem eigenen Leser vergleichen (CI)
//   node scripts/netze/pruefen.js --tabelle [--write]      Tabellen für docs/betrieb/netze.md
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { parse, Tagged, untag } = require("./yaml");

const ROOT = path.join(__dirname, "..", "..");
const PLAN_DATEI = path.join(__dirname, "netzplan.json");
const DOKU_DATEI = path.join(ROOT, "docs", "betrieb", "netze.md");
const START = "<!-- netzplan:start -->";
const ENDE = "<!-- netzplan:end -->";

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Tagged);
const sortiert = (xs) => [...new Set(xs)].sort();
const liste = (xs) => sortiert(xs).join(", ");

function ladePlan(datei = PLAN_DATEI) {
  return JSON.parse(fs.readFileSync(datei, "utf8"));
}

function leseCompose(datei) {
  try {
    return parse(fs.readFileSync(datei, "utf8"));
  } catch (err) {
    err.message = `${path.basename(datei)}: ${err.message}`;
    throw err;
  }
}

// --- Overlay wie docker compose: Mappings je Schlüssel, Listen aneinander, !override/!reset -------

function clone(v) {
  if (v instanceof Tagged) return new Tagged(v.tag, clone(v.value));
  if (Array.isArray(v)) return v.map(clone);
  if (isMap(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
  return v;
}

// networks/environment eines Dienstes dürfen Liste oder Mapping sein; zusammengeführt wird je Name.
function alsMapping(v, pfad) {
  v = untag(v);
  if (v == null) return {};
  if (isMap(v)) return v;
  if (!Array.isArray(v)) throw new Error(`${pfad}: Liste oder Mapping erwartet`);
  const out = {};
  for (const x of v) {
    const s = String(x);
    if (pfad.endsWith(".environment")) {
      const i = s.indexOf("=");
      out[i < 0 ? s : s.slice(0, i)] = i < 0 ? null : s.slice(i + 1);
    } else {
      out[s] = null;
    }
  }
  return out;
}

function mergeWert(a, b, pfad) {
  if (b instanceof Tagged) {
    if (b.tag === "!reset") return undefined;
    if (b.tag === "!override") return clone(b.value);
    throw new Error(`${pfad}: Tag ${b.tag} wird nicht unterstützt`);
  }
  if (/^services\.[^.]+\.(?:networks|environment)$/.test(pfad)) {
    return mergeMappings(alsMapping(a, pfad), alsMapping(b, pfad), pfad);
  }
  if (isMap(a) && isMap(b)) return mergeMappings(a, b, pfad);
  if (Array.isArray(a) && Array.isArray(b)) {
    const seen = new Set();
    return [...a, ...b].filter((x) => {
      const k = JSON.stringify(x);
      return seen.has(k) ? false : seen.add(k);
    }).map(clone);
  }
  return clone(b);
}

function mergeMappings(a, b, pfad) {
  const out = clone(untag(a)) || {};
  for (const [k, v] of Object.entries(untag(b) || {})) {
    const p = pfad ? `${pfad}.${k}` : k;
    let r;
    if (Object.prototype.hasOwnProperty.call(out, k)) r = mergeWert(out[k], v, p);
    else if (v instanceof Tagged) r = v.tag === "!reset" ? undefined : clone(v.value);
    else r = clone(v);
    if (r === undefined) delete out[k];
    else out[k] = r;
  }
  return out;
}

function zusammenfuehren(docs) {
  return docs.reduce((acc, d) => mergeMappings(acc, d, ""), {});
}

// --- Modell: nur, was der Wächter braucht ---------------------------------------------------------

function netzeVon(v, pfad) {
  v = untag(v);
  if (v == null) return null;
  if (Array.isArray(v)) return v.map(String);
  if (isMap(v)) return Object.keys(v);
  throw new Error(`${pfad}: Liste oder Mapping erwartet`);
}

function envVon(v, pfad) {
  const m = alsMapping(v, pfad);
  return Object.fromEntries(Object.entries(m).map(([k, x]) => [k, x == null ? "" : String(untag(x))]));
}

function buildVerzeichnis(b) {
  b = untag(b);
  const ctx = isMap(b) ? b.context : b;
  if (ctx == null) return null;
  return path.posix.basename(String(ctx).replace(/\\/g, "/").replace(/\/+$/, "")) || null;
}

function modell(doc) {
  doc = untag(doc);
  if (!isMap(doc)) throw new Error("Compose-Dokument ist kein Mapping");
  const networks = {};
  for (const [key, d0] of Object.entries(untag(doc.networks) || {})) {
    const d = untag(d0) || {};
    networks[key] = {
      internal: untag(d.internal) === true,
      external: untag(d.external) === true || isMap(untag(d.external)),
      name: d.name == null ? null : String(untag(d.name)),
    };
  }
  const services = {};
  for (const [svc, d0] of Object.entries(untag(doc.services) || {})) {
    const d = untag(d0) || {};
    const ports = untag(d.ports);
    services[svc] = {
      networks: netzeVon(d.networks, `services.${svc}.networks`),
      env: envVon(d.environment, `services.${svc}.environment`),
      ports: Array.isArray(ports) ? ports : [],
      build: buildVerzeichnis(d.build),
      image: d.image == null ? null : String(untag(d.image)),
    };
  }
  return { name: doc.name == null ? "" : String(untag(doc.name)), networks, services };
}

function composeModell(dateien) {
  return modell(zusammenfuehren(dateien.map((f) => leseCompose(path.resolve(ROOT, f)))));
}

// Für den Vergleich mit `docker compose config`: Netze je Dienst, Eigenschaften je Netz.
function topologie(m) {
  return {
    netze: Object.fromEntries(Object.keys(m.networks).sort().map((k) => [k, { internal: m.networks[k].internal, external: m.networks[k].external }])),
    dienste: Object.fromEntries(Object.keys(m.services).sort().map((s) => [s, sortiert(m.services[s].networks || [])])),
  };
}

function topologieAbweichungen(a, b, nameA, nameB) {
  const out = [];
  const ta = topologie(a);
  const tb = topologie(b);
  for (const art of ["netze", "dienste"]) {
    for (const k of sortiert([...Object.keys(ta[art]), ...Object.keys(tb[art])])) {
      const x = JSON.stringify(ta[art][k]);
      const y = JSON.stringify(tb[art][k]);
      if (x !== y) out.push(`${art === "netze" ? "Netz" : "Dienst"} ${k}: ${nameA} ${x ?? "fehlt"}, ${nameB} ${y ?? "fehlt"}`);
    }
  }
  return out;
}

// --- Kanten aus Code, compose und Caddyfiles ------------------------------------------------------

const SKIP_DIRS = new Set(["node_modules", "test", "tests", "public", "migrations", "data", "fixtures", "dist"]);
const SKIP_DATEI = /(?:\.test\.js|^seed-demo.*\.js|^test-db\.js)$/;
const CODE_DATEI = /\.(?:js|cjs|mjs|sh)$/;
const CADDYFILE = /(?:^|\.)Caddyfile(?:\..+)?$/; // Caddyfile, extra/<name>.Caddyfile
const URL_RE = /\b(?:https?|wss?):\/\/([a-z][a-z0-9-]*):(\d{2,5})\b/g;
const FETCH_RE = /\bserviceFetch\(\s*["'`]([a-z][a-z0-9-]*)["'`]/g;
// Empfänger-Allowlist der Dienst-Tokens: serviceAuth/authenticateService(…, { app: "x", allow: [...] }).
const ALLOW_RE = /\bapp:\s*["'`]([a-z][a-z0-9-]*)["'`]\s*,\s*allow:\s*\[([^\]]*)\]/g;
const NAME_RE = /["'`]([a-z][a-z0-9-]*)["'`]/g;
const UPSTREAM_RE = /(?<![\w.:/-])([a-z][a-z0-9-]*):(\d{2,5})\b/g;
const KOMMENTARZEILE = /^\s*(?:\/\/|\/\*|\*|#)/;
const PG_ENV = /^(?:PGHOST|DATABASE_URL|POSTGRES_HOST|[A-Z0-9_]*_POSTGRESQL__HOST)$/;

function dateienUnter(dir, nurCaddyfile, out = []) {
  let eintraege;
  try {
    eintraege = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of eintraege) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) dateienUnter(p, nurCaddyfile, out);
    } else if (CADDYFILE.test(e.name) || (!nurCaddyfile && CODE_DATEI.test(e.name) && !SKIP_DATEI.test(e.name))) {
      out.push(p);
    }
  }
  return out;
}

// Verzeichnis → Dienst: build-Kontext (./sites baut sites-gateway), sonst gleichnamiges Verzeichnis
// eines Dienstes ohne build (Caddy-Abbilder: caddy, dashboard, authbrand, shared → nur Caddyfiles).
function verzeichnisse(m, root = ROOT) {
  const out = new Map();
  for (const [svc, d] of Object.entries(m.services)) if (d.build) out.set(d.build, { dienst: svc, nurCaddyfile: false });
  for (const [svc, d] of Object.entries(m.services)) {
    if (!d.build && !out.has(svc) && fs.existsSync(path.join(root, svc))) out.set(svc, { dienst: svc, nurCaddyfile: true });
  }
  return out;
}

const KERN_REQUIRE_RE = /require\(\s*["'`]@emha\/stack-core\/([\w.-]+?)(?:\.js)?["'`]\s*\)/g;

// packages/stack-core: Zeilen (ohne Kommentare) je Bibliothek und die Hülle der internen
// require("./x")-Verweise (customers-sync lädt service-auth …).
function kernBibliotheken(root) {
  const dir = path.join(root, "packages", "stack-core");
  const zeilenCache = new Map();
  const zeilen = (lib) => {
    if (!zeilenCache.has(lib)) {
      let text = "";
      try { text = fs.readFileSync(path.join(dir, `${lib}.js`), "utf8"); } catch { /* fehlt: keine Kanten */ }
      zeilenCache.set(lib, text.split(/\r?\n/).map((zeile, i) => ({ zeile, nr: i + 1 })).filter((z) => !KOMMENTARZEILE.test(z.zeile)));
    }
    return zeilenCache.get(lib);
  };
  const huelle = (start) => {
    const out = new Set();
    const offen = [start];
    while (offen.length) {
      const lib = offen.pop();
      if (out.has(lib)) continue;
      out.add(lib);
      for (const { zeile } of zeilen(lib)) {
        for (const t of zeile.matchAll(/require\(\s*["']\.\/([\w.-]+?)(?:\.js)?["']\s*\)/g)) offen.push(t[1]);
      }
    }
    return out;
  };
  return { zeilen, huelle };
}

function codeKanten(m, plan, root = ROOT) {
  const dienste = new Set(Object.keys(m.services));
  const dirs = verzeichnisse(m, root);
  const alsDienst = (name) => (dienste.has(name) ? name : dirs.has(name) ? dirs.get(name).dienst : null);
  const kanten = new Map();
  const add = (von, nach, quelle) => {
    if (!nach || von === nach) return;
    const k = `${von}→${nach}`;
    if (!kanten.has(k)) kanten.set(k, { von, nach, quelle });
  };

  const codeZeile = (dienst, zeile, quelle) => {
    for (const t of zeile.matchAll(URL_RE)) if (dienste.has(t[1])) add(dienst, t[1], quelle);
    for (const t of zeile.matchAll(FETCH_RE)) add(dienst, alsDienst(t[1]) || t[1], quelle);
    for (const t of zeile.matchAll(ALLOW_RE)) {
      for (const a of t[2].matchAll(NAME_RE)) add(alsDienst(a[1]) || a[1], alsDienst(t[1]) || t[1], quelle);
    }
  };
  const kern = kernBibliotheken(root);

  for (const [dir, { dienst, nurCaddyfile }] of dirs) {
    for (const datei of dateienUnter(path.join(root, dir), nurCaddyfile)) {
      const rel = path.relative(root, datei).split(path.sep).join("/");
      const caddy = CADDYFILE.test(path.basename(datei));
      fs.readFileSync(datei, "utf8").split(/\r?\n/).forEach((zeile, i) => {
        if (KOMMENTARZEILE.test(zeile)) return;
        const quelle = `${rel}:${i + 1}`;
        if (caddy) {
          for (const t of zeile.replace(/\s#.*$/, "").matchAll(UPSTREAM_RE)) if (dienste.has(t[1])) add(dienst, t[1], quelle);
          return;
        }
        codeZeile(dienst, zeile, quelle);
        // Gemeinsame Bibliotheken (@emha/stack-core, packages/stack-core): ihre Verbindungen gehören
        // dem Dienst, der sie lädt — früher lag dafür eine Kopie in <app>/lib/ und wurde dort gezählt.
        for (const t of zeile.matchAll(KERN_REQUIRE_RE)) {
          for (const lib of kern.huelle(t[1])) {
            for (const { zeile: kz, nr } of kern.zeilen(lib)) codeZeile(dienst, kz, `${quelle} → packages/stack-core/${lib}.js:${nr}`);
          }
        }
      });
    }
  }

  // Ausgelagerte Allowlists (ROUTES mit apps) der Empfänger customers und settings.
  for (const [datei, empfaenger] of Object.entries(plan.allowlisten || {})) {
    let mod;
    try {
      mod = require(path.join(root, datei));
    } catch (err) {
      throw new Error(`Allowlist ${datei} nicht lesbar (${err.message}) — scripts/netze/netzplan.json „allowlisten" anpassen`);
    }
    if (!Array.isArray(mod.ROUTES)) throw new Error(`Allowlist ${datei} exportiert kein ROUTES`);
    for (const r of mod.ROUTES) {
      for (const a of r.apps || []) add(alsDienst(a) || a, empfaenger, `${datei}: ${r.name || r.re}`);
    }
  }

  for (const [svc, d] of Object.entries(m.services)) {
    for (const [name, wert] of Object.entries(d.env)) {
      const quelle = `docker-compose.yml: ${svc}.${name}`;
      for (const t of wert.matchAll(URL_RE)) if (dienste.has(t[1])) add(svc, t[1], quelle);
      if (PG_ENV.test(name)) {
        const host = /^[a-z]+:\/\//.test(wert) ? (/@([^:/?]+)/.exec(wert) || [])[1] : wert;
        if (host && dienste.has(host)) add(svc, host, quelle);
      }
    }
  }
  return [...kanten.values()];
}

function planKanten(plan) {
  const out = [];
  for (const k of plan.kanten || []) for (const nach of k.nach) out.push({ von: k.von, nach, wozu: k.wozu });
  return out;
}

// --- Prüfungen ------------------------------------------------------------------------------------

function pruefe(m, plan, { codeKanten: code = [] } = {}) {
  const probleme = [];
  const P = (s) => probleme.push(s);
  const dienste = Object.keys(m.services);
  const netze = (svc) => (m.services[svc] && m.services[svc].networks) || [];
  const mitglieder = (netz) => dienste.filter((s) => netze(s).includes(netz));
  const teilen = (a, b) => netze(a).filter((n) => netze(b).includes(n));
  const planNetze = plan.netze || {};
  const pgServer = plan.postgresDienst;

  // Der Plan selbst nennt nur Dienste, die es gibt (sonst prüfte eine veraltete Liste nichts mehr)
  const genannt = [
    ...Object.entries(planNetze).flatMap(([k, n]) => [...(n.nur || []), ...(n.mindestens || [])].map((s) => [s, `netze.${k}`])),
    ...Object.entries(plan.geschuetzt || {}).flatMap(([k, g]) => [k, ...g.erlaubt].map((s) => [s, `geschuetzt.${k}`])),
    ...[pgServer, ...(plan.ohneAusgang || []), ...(plan.ports || [])].map((s) => [s, "postgresDienst/ohneAusgang/ports"]),
  ];
  for (const [s, wo] of genannt) if (!m.services[s]) P(`Netzplan (${wo}) nennt den unbekannten Dienst „${s}"`);

  // Netze und ihre Eigenschaften
  for (const key of Object.keys(m.networks)) if (!planNetze[key]) P(`Netz „${key}" steht nicht im Netzplan`);
  for (const [key, soll] of Object.entries(planNetze)) {
    const ist = m.networks[key];
    if (!ist) {
      P(`Netz „${key}" aus dem Netzplan fehlt in der Compose-Datei`);
      continue;
    }
    if (Boolean(soll.extern) !== ist.external) P(`Netz „${key}": external ist ${ist.external}, laut Plan ${Boolean(soll.extern)}`);
    if (!soll.extern && Boolean(soll.intern) !== ist.internal) P(`Netz „${key}": internal ist ${ist.internal}, laut Plan ${Boolean(soll.intern)}`);
    if (!ist.external && ist.name && ist.name !== `${m.name}_${key}`) {
      P(`Netz „${key}" hat den festen Namen „${ist.name}" — Produktiv und Staging teilten es sich`);
    }
    const drin = mitglieder(key);
    if (soll.nur) {
      const zuviel = drin.filter((s) => !soll.nur.includes(s));
      const fehlt = soll.nur.filter((s) => m.services[s] && !drin.includes(s));
      if (zuviel.length) P(`Netz „${key}": ${liste(zuviel)} gehört nicht hinein (erlaubt: ${liste(soll.nur)})`);
      if (fehlt.length) P(`Netz „${key}": ${liste(fehlt)} fehlt`);
    }
    for (const s of soll.mindestens || []) if (!drin.includes(s)) P(`Netz „${key}": ${s} fehlt`);
  }

  // Jeder Dienst ausdrücklich in bekannten Netzen (sonst legte compose ein Standardnetz an)
  for (const s of dienste) {
    if (!m.services[s].networks || m.services[s].networks.length === 0) P(`Dienst ${s} hängt in keinem Netz (landete im Standardnetz)`);
    for (const n of netze(s)) if (!m.networks[n]) P(`Dienst ${s} nutzt das nicht deklarierte Netz „${n}"`);
  }

  // Geschützte Dienste: wer sie über irgendein Netz erreicht
  for (const [svc, g] of Object.entries(plan.geschuetzt || {})) {
    if (!m.services[svc]) continue;
    const nachbarn = dienste.filter((s) => s !== svc && teilen(s, svc).length);
    const fremde = nachbarn.filter((s) => !g.erlaubt.includes(s));
    if (fremde.length) P(`${svc} ist erreichbar von ${liste(fremde)} (erlaubt nur: ${liste(g.erlaubt)})`);
  }

  // Postgres: wer Zugangsdaten hat, hängt im Postgres-Netz — und nur der
  const pgNetze = Object.keys(planNetze).filter((k) => planNetze[k].postgres);
  const pgNutzer = dienste.filter((s) => Object.keys(m.services[s].env).some((k) => PG_ENV.test(k)));
  for (const s of pgNutzer) {
    if (!netze(s).some((n) => pgNetze.includes(n))) P(`${s} hat Postgres-Zugangsdaten, hängt aber in keinem Postgres-Netz (${pgNetze.join(", ")})`);
  }
  for (const n of pgNetze) {
    for (const s of mitglieder(n)) {
      if (s !== pgServer && !pgNutzer.includes(s)) P(`${s} hängt im Postgres-Netz „${n}", spricht aber kein Postgres`);
    }
    if (!mitglieder(n).includes(pgServer)) P(`Postgres-Netz „${n}" ohne ${pgServer}`);
  }

  // Internet-Ausgang und Ports
  const hatAusgang = (s) => netze(s).some((n) => m.networks[n] && !m.networks[n].internal);
  for (const s of dienste) {
    const ohne = (plan.ohneAusgang || []).includes(s);
    if (ohne && hatAusgang(s)) P(`${s} darf kein Internet haben, hängt aber in einem Netz ohne internal: true`);
    if (!ohne && netze(s).length && !hatAusgang(s)) P(`${s} hätte kein Internet mehr (nur interne Netze)`);
    if (m.services[s].ports.length && !(plan.ports || []).includes(s)) P(`${s} veröffentlicht Ports — das darf nur ${liste(plan.ports || [])}`);
  }

  // Kanten der Tabelle: gemeinsames Netz
  for (const k of planKanten(plan)) {
    if (!m.services[k.von]) {
      P(`Kante ${k.von} → ${k.nach}: Dienst ${k.von} gibt es nicht`);
      continue;
    }
    if (!m.services[k.nach]) {
      P(`Kante ${k.von} → ${k.nach}: Dienst ${k.nach} gibt es nicht`);
    } else if (!teilen(k.von, k.nach).length) {
      P(`Kante ${k.von} → ${k.nach} (${k.wozu}): kein gemeinsames Netz`);
    }
  }

  // Kanten aus dem Code müssen in der Tabelle stehen
  const bekannt = new Set(planKanten(plan).map((k) => `${k.von}→${k.nach}`));
  for (const k of code) {
    if (!bekannt.has(`${k.von}→${k.nach}`)) P(`${k.quelle}: ${k.von} → ${k.nach} steht nicht in der Kanten-Tabelle (scripts/netze/netzplan.json)`);
  }
  return probleme;
}

// --- Tabellen für docs/betrieb/netze.md -----------------------------------------------------------

const zelle = (s) => String(s).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

function tabelle(m, plan) {
  const netze = (svc) => (m.services[svc] && m.services[svc].networks) || [];
  const dienste = Object.keys(m.services).sort();
  const zeilen = ["### Netze", "", "| Netz | Internet | Mitglieder | Zweck |", "|---|---|---|---|"];
  for (const [key, soll] of Object.entries(plan.netze)) {
    const drin = dienste.filter((s) => netze(s).includes(key));
    const internet = soll.extern ? "extern angelegt" : soll.intern ? "nein (`internal: true`)" : "ja";
    const zweck = soll.ausgang ? `${soll.zweck} ${soll.ausgang}` : soll.zweck;
    zeilen.push(`| \`${key}\` | ${internet} | ${zelle(drin.join(", "))} | ${zelle(zweck)} |`);
  }
  zeilen.push("", "### Geschützte Dienste", "", "| Dienst | erreichbar nur von | Warum |", "|---|---|---|");
  for (const [svc, g] of Object.entries(plan.geschuetzt)) zeilen.push(`| \`${svc}\` | ${zelle(liste(g.erlaubt))} | ${zelle(g.warum)} |`);
  // „über": je Ziel das erste gemeinsame Netz in der Reihenfolge des Plans (edge vor db …) — teilen
  // zwei Apps zusätzlich db, läuft der Aufruf trotzdem als App-Kante über edge.
  const reihenfolge = Object.keys(plan.netze);
  const ueberFuer = (von, nach) => reihenfolge.find((x) => netze(von).includes(x) && netze(nach).includes(x)) || null;
  zeilen.push("", "### Kanten-Tabelle", "", "| Quelle | Ziel | über | Wofür |", "|---|---|---|---|");
  for (const k of plan.kanten) {
    const ueber = sortiert(k.nach.map((n) => ueberFuer(k.von, n)).filter(Boolean));
    zeilen.push(`| ${k.von} | ${zelle(k.nach.join(", "))} | ${ueber.map((x) => `\`${x}\``).join(", ") || "–"} | ${zelle(k.wozu)} |`);
  }
  return zeilen.join("\n");
}

function dokuMitTabelle(text, tab) {
  const a = text.indexOf(START);
  const b = text.indexOf(ENDE);
  if (a < 0 || b < a) throw new Error(`docs/betrieb/netze.md: Marker ${START} … ${ENDE} fehlen`);
  return `${text.slice(0, a + START.length)}\n${tab}\n${text.slice(b)}`;
}

// --- Aufruf ---------------------------------------------------------------------------------------

function dateiPruefung(plan, dateien) {
  const m = composeModell(dateien);
  return [[dateien.join(" + "), pruefe(m, plan, { codeKanten: codeKanten(m, plan) })]];
}

function main(argv) {
  const plan = ladePlan();
  if (argv[0] === "--tabelle") {
    const tab = tabelle(composeModell(["docker-compose.yml"]), plan);
    if (argv[1] === "--write") {
      fs.writeFileSync(DOKU_DATEI, dokuMitTabelle(fs.readFileSync(DOKU_DATEI, "utf8"), tab));
      console.log(`docs/betrieb/netze.md: Tabellen aktualisiert`);
    } else {
      console.log(tab);
    }
    return 0;
  }
  let ergebnisse;
  if (argv[0] === "--compose-json") {
    const quelle = argv[1];
    const dateien = argv.slice(2);
    if (!quelle || dateien.length === 0) {
      console.error("Aufruf: … config --no-interpolate --format json | node scripts/netze/pruefen.js --compose-json - <datei> [<datei> …]");
      return 2;
    }
    const json = JSON.parse(fs.readFileSync(quelle === "-" ? 0 : quelle, "utf8"));
    const docker = modell(json);
    const eigen = composeModell(dateien);
    const titel = `docker compose config (${dateien.join(" + ")})`;
    ergebnisse = [[titel, [
      ...pruefe(docker, plan, { codeKanten: codeKanten(docker, plan) }),
      ...topologieAbweichungen(eigen, docker, "eigener Leser", "docker compose").map((s) => `Abweichung: ${s}`),
    ]]];
  } else if (argv.every((a) => !a.startsWith("-"))) {
    ergebnisse = dateiPruefung(plan, argv.length ? argv : ["docker-compose.yml"]);
  } else {
    console.error("Aufruf: node scripts/netze/pruefen.js [<datei> … | --tabelle [--write] | --compose-json - <datei> …]");
    return 2;
  }
  let fehler = 0;
  for (const [titel, probleme] of ergebnisse) {
    if (probleme.length === 0) {
      console.log(`Netzplan: ${titel} — in Ordnung`);
      continue;
    }
    fehler += probleme.length;
    console.error(`Netzplan: ${titel} — ${probleme.length} Befund(e):`);
    for (const p of probleme) console.error(`  - ${p}`);
  }
  return fehler ? 1 : 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`Netzplan: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  ROOT,
  START,
  ENDE,
  ladePlan,
  leseCompose,
  zusammenfuehren,
  modell,
  composeModell,
  topologie,
  topologieAbweichungen,
  codeKanten,
  planKanten,
  pruefe,
  tabelle,
  dokuMitTabelle,
  dateiPruefung,
};
