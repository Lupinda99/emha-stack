// Integration tests against the live server inside the container. Run:
//   docker exec stack-go-1 node test/integration.js
// Creates its own test objects (named "__itest__") and deletes them at the end.
const assert = require("node:assert/strict");
const { pool } = require("../lib/db");
const BASE = "http://localhost:3000";
const SECRET = process.env.INTERNAL_SECRET;
const ADMIN = { "X-Internal-Auth": SECRET, "X-Authentik-Email": "itest@emha.app", "X-Authentik-Groups": "admins", "Content-Type": "application/json" };
// Mitglied von tool-go ohne admins: darf Einstellungen lesen, aber nicht ändern.
const MEMBER = { "X-Internal-Auth": SECRET, "X-Authentik-Email": "member@emha.app", "X-Authentik-Groups": "tool-go", "Content-Type": "application/json" };
const PUB = (extra = {}) => ({ "X-Internal-Auth": SECRET, ...extra });
const results = [];
async function t(name, fn) {
  try {
    await fn();
    results.push(["ok", name]);
    console.log("ok   ", name);
  } catch (e) {
    results.push(["FAIL", name, e]);
    console.log("FAIL ", name, "\n     ", e && e.message);
  }
}
const api = async (method, p, body, headers = ADMIN) => {
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body), redirect: "manual" });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, text, json };
};
const created = { links: [], pixels: [], images: [], files: [], sites: [], mailings: [], campaigns: [] };

(async () => {
  await t("migration: v1 tables gone, v2 tables exist", async () => {
    const q = async (n) => (await pool.query("SELECT to_regclass($1) AS t", [`public.${n}`])).rows[0].t;
    assert.equal(await q("clicks"), null);
    assert.equal(await q("pixel_opens"), null);
    for (const n of ["hits", "visitors", "images", "files", "sites", "mailings", "mailing_recipients", "settings"]) assert.ok(await q(n), n);
    const cols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='conversions'")).rows.map((r) => r.column_name);
    assert.ok(cols.includes("hit_id") && !cols.includes("click_id"));
    const lcols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='links'")).rows.map((r) => r.column_name);
    assert.ok(lcols.includes("capture_mode") && !lcols.includes("gps_enabled"));
  });

  let linkCode, pixelToken, hitToken;
  await t("public: create link + follow records a click hit", async () => {
    const r = await api("POST", "/api/links", { target_url: "https://example.com/x", title: "__itest__redirect" });
    assert.equal(r.status, 201);
    created.links.push(r.json.item.id);
    linkCode = r.json.item.short_code;
    const follow = await fetch(BASE + "/" + linkCode, { headers: PUB({ "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36", "accept-language": "de-DE", "x-forwarded-for": "8.8.8.8" }), redirect: "manual" });
    assert.equal(follow.status, 302);
    const loc = follow.headers.get("location");
    assert.match(loc, /_gk=/);
    assert.match(follow.headers.get("set-cookie") || "", /_gv=/);
    hitToken = new URL(loc).searchParams.get("_gk");
    const { rows } = await pool.query("SELECT * FROM hits WHERE token=$1", [hitToken]);
    assert.equal(rows[0].event, "click");
    assert.equal(rows[0].ip_asn, 15169);
    assert.equal(rows[0].browser, "Chrome");
    assert.equal(rows[0].is_bot, false);
  });
  await t("public: bot UA flagged, still stored", async () => {
    await fetch(BASE + "/" + linkCode, { headers: PUB({ "user-agent": "Slackbot-LinkExpanding 1.0", "x-forwarded-for": "8.8.8.8" }), redirect: "manual" });
    const { rows } = await pool.query("SELECT is_bot, bot_reason FROM hits WHERE carrier_type='link' AND is_bot=true ORDER BY id DESC LIMIT 1");
    assert.equal(rows[0].is_bot, true);
    assert.equal(rows[0].bot_reason, "Slackbot");
  });
  await t("public: conversion against the click token", async () => {
    const r = await api("POST", "/api/conversions", { token: hitToken, value: 42, label: "__itest__" }, PUB({ "Content-Type": "application/json" }));
    assert.equal(r.status, 201);
    const { rows } = await pool.query("SELECT * FROM conversions WHERE hit_id=(SELECT id FROM hits WHERE token=$1)", [hitToken]);
    assert.equal(Number(rows[0].value), 42);
  });
  await t("public: pixel open + gmail proxy detection", async () => {
    const p = await api("POST", "/api/pixels", { name: "__itest__pixel" });
    created.pixels.push(p.json.item.id);
    pixelToken = p.json.item.token;
    const png = await fetch(BASE + "/px/" + pixelToken + ".png", { headers: PUB({ "user-agent": "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)", "x-forwarded-for": "66.102.8.1" }) });
    assert.equal(png.headers.get("content-type"), "image/png");
    const { rows } = await pool.query("SELECT email_client, proxied, is_bot FROM hits WHERE carrier_type='pixel' AND carrier_id=$1 ORDER BY id DESC LIMIT 1", [p.json.item.id]);
    assert.equal(rows[0].email_client, "Gmail");
    assert.equal(rows[0].proxied, true);
    assert.equal(rows[0].is_bot, false);
  });
  await t("public: unknown pixel token still 200 png", async () => {
    const png = await fetch(BASE + "/px/deadbeef.png", { headers: PUB() });
    assert.equal(png.status, 200);
    assert.equal(png.headers.get("content-type"), "image/png");
  });
  let siteKey;
  await t("public: beacon pageview + engagement + client sanitize", async () => {
    const s = await api("POST", "/api/sites", { name: "__itest__site", domain: "kunde.de" });
    created.sites.push(s.json.item.id);
    siteKey = s.json.item.site_key;
    const bv = await api("POST", "/api/beacon", { site_key: siteKey, event: "pageview", page_url: "https://kunde.de/start", page_title: "Start", client: { screen_w: 1920, evil: 1, tz: "Europe/Berlin" } }, PUB({ "Content-Type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36", "x-forwarded-for": "8.8.8.8" }));
    assert.equal(bv.status, 201);
    const tok = bv.json.hit_token;
    const eng = await api("POST", `/api/beacon/${tok}/engagement`, { duration_ms: 5000, scroll_pct: 80, clicks: 3 }, PUB({ "Content-Type": "application/json" }));
    assert.equal(eng.status, 204);
    const { rows } = await pool.query("SELECT client, engagement FROM hits WHERE token=$1", [tok]);
    assert.deepEqual(rows[0].client, { screen_w: 1920, tz: "Europe/Berlin" });
    assert.equal(rows[0].engagement.scroll_pct, 80);
  });
  await t("public: t.js served + CORS open", async () => {
    const js = await fetch(BASE + "/t.js", { headers: PUB() });
    assert.match(js.headers.get("content-type"), /javascript/);
    const conv = await fetch(BASE + "/api/conversions", { method: "OPTIONS", headers: PUB() });
    assert.equal(conv.headers.get("access-control-allow-origin"), "*");
  });

  await t("carriers: link capture_mode + reserved code", async () => {
    const ok = await api("POST", "/api/links", { target_url: "https://a.de", capture_mode: "beacon", custom_code: "itestbeacon" });
    assert.equal(ok.status, 201);
    created.links.push(ok.json.item.id);
    assert.equal(ok.json.item.capture_mode, "beacon");
    const bad = await api("POST", "/api/links", { target_url: "https://a.de", custom_code: "i" });
    assert.equal(bad.status, 400);
  });
  await t("carriers: edit all fields incl short_code", async () => {
    const c = await api("POST", "/api/campaigns", { name: "__itest__c" });
    created.campaigns.push(c.json.item.id);
    const id = created.links[created.links.length - 1];
    const up = await api("PATCH", `/api/links/${id}`, { short_code: "itestbeacon2", capture_mode: "gps", campaign_id: c.json.item.id, utm_source: "news", customer_id: 1, customer_name: "ACME" });
    assert.equal(up.status, 200);
    assert.equal(up.json.item.short_code, "itestbeacon2");
    assert.equal(up.json.item.capture_mode, "gps");
  });
  await t("carriers: image upload validates magic bytes + size", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100806000000", "hex");
    const good = await fetch(BASE + "/api/images?name=__itest__img", { method: "POST", headers: { ...ADMIN, "Content-Type": "application/octet-stream" }, body: png });
    assert.equal(good.status, 201);
    created.images.push((await good.json()).item.id);
    const svg = await fetch(BASE + "/api/images?name=__itest__svg", { method: "POST", headers: { ...ADMIN, "Content-Type": "application/octet-stream" }, body: Buffer.from("<svg></svg>") });
    assert.equal(svg.status, 400);
  });
  await t("carriers: file upload + attachment download", async () => {
    const up = await fetch(BASE + "/api/files?name=__itest__f&filename=liste.pdf", { method: "POST", headers: { ...ADMIN, "Content-Type": "application/octet-stream" }, body: Buffer.from("%PDF-1.4 test") });
    assert.equal(up.status, 201);
    const item = (await up.json()).item;
    created.files.push(item.id);
    const dl = await fetch(BASE + "/f/" + item.token + "/liste.pdf", { headers: PUB() });
    assert.match(dl.headers.get("content-disposition"), /attachment/);
    assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  });
  await t("carriers: list filters", async () => {
    const q = await api("GET", "/api/links?q=itestbeacon2");
    assert.ok(q.json.items.length >= 1);
    const arch = await api("GET", "/api/links?archived=1");
    assert.ok(Array.isArray(arch.json.items));
  });

  await t("mailings: create + auto pixel + recipients + preview + export", async () => {
    const link = await api("POST", "/api/links", { target_url: "https://a.de", custom_code: "itestml" });
    created.links.push(link.json.item.id);
    const m = await api("POST", "/api/mailings", { name: "__itest__mail", subject: "Hi", body_html: "Hallo {{name}}: {{link:itestml}} {{pixel}}" });
    assert.equal(m.status, 201);
    created.mailings.push(m.json.item.id);
    assert.ok(m.json.item.pixel_id);
    const rec = await api("POST", `/api/mailings/${m.json.item.id}/recipients`, { csv: "email;name\na@b.de;Anna\nbad;X" });
    assert.equal(rec.json.added, 1);
    assert.equal(rec.json.errors.length, 1);
    const pv = await api("POST", `/api/mailings/${m.json.item.id}/preview`, {});
    assert.match(pv.json.html, /Anna/);
    // Vorschau: Link mit neutralem Token, kein Oeffnungs-Pixel (sonst zaehlte das Anzeigen der
    // Vorschau als Oeffnung beim ersten Empfaenger).
    assert.match(pv.json.html, /\/itestml\?r=VORSCHAU/);
    assert.doesNotMatch(pv.json.html, /px\//);
    const zip = await fetch(BASE + `/api/mailings/${m.json.item.id}/export.zip`, { headers: ADMIN });
    assert.equal(zip.headers.get("content-type"), "application/zip");
    assert.ok((await zip.arrayBuffer()).byteLength > 0);
  });

  await t("campaigns: detail aggregates all carrier types", async () => {
    const id = created.campaigns[0];
    const d = await api("GET", `/api/campaigns/${id}`);
    assert.equal(d.status, 200);
    assert.ok(d.json.carriers.link);
    assert.ok(Array.isArray(d.json.carriers.pixel.items));
  });
  await t("admin: customers never 500s, settings round-trip", async () => {
    const c = await api("GET", "/api/customers");
    assert.equal(c.status, 200);
    assert.ok(Array.isArray(c.json.customers));
    const denied = await api("PUT", "/api/settings", { ip_retention_days: "90" }, MEMBER);
    assert.equal(denied.status, 403);
    const put = await api("PUT", "/api/settings", { ip_retention_days: "90", privacy_text: "__itest__privacy" });
    assert.equal(put.json.ip_retention_days, "90");
    const ds = await fetch(BASE + "/datenschutz", { headers: PUB() });
    assert.match(await ds.text(), /__itest__privacy/);
    await api("PUT", "/api/settings", { ip_retention_days: "0", privacy_text: "" });
  });

  await t("stats: overview totals + bots + csv + visitor", async () => {
    const ov = await api("GET", "/api/stats/overview?range=all");
    assert.equal(ov.status, 200);
    assert.ok(ov.json.totals.hits >= 1);
    const ovBots = await api("GET", "/api/stats/overview?range=all&bots=1");
    assert.ok(ovBots.json.totals.hits >= ov.json.totals.hits);
    assert.ok(ov.json.totals.bot_count >= 1);
    const csv = await fetch(BASE + "/api/hits.csv?range=all", { headers: ADMIN });
    const body = await csv.text();
    assert.match(body.split("\r\n")[0], /carrier_type/);
    const vid = (await pool.query("SELECT visitor_id FROM hits WHERE token=$1", [hitToken])).rows[0].visitor_id;
    if (vid) {
      const v = await api("GET", `/api/visitors/${vid}`);
      assert.equal(v.status, 200);
      assert.ok(v.json.hits.length >= 1);
    }
  });

  // cleanup — delete created carriers, then any hits/carriers/visitors they left behind. Real-UA
  // test traffic doesn't match a "__itest__" UA filter, so purge by the test author + orphan-hit
  // sweep (a mailing's auto-pixel and hits have no cascade from the carrier row).
  for (const [kind, ids] of Object.entries(created)) for (const id of ids) await api("DELETE", `/api/${kind}/${id}`).catch(() => {});
  await pool
    .query(
      `DELETE FROM pixels WHERE created_by='itest@emha.app';
       DELETE FROM links WHERE created_by='itest@emha.app';
       DELETE FROM sites WHERE created_by='itest@emha.app';
       DELETE FROM images WHERE created_by='itest@emha.app';
       DELETE FROM files WHERE created_by='itest@emha.app';
       DELETE FROM mailings WHERE created_by='itest@emha.app';
       DELETE FROM campaigns WHERE created_by='itest@emha.app';
       DELETE FROM hits h WHERE NOT (
         (h.carrier_type='link'  AND EXISTS(SELECT 1 FROM links  x WHERE x.id=h.carrier_id)) OR
         (h.carrier_type='pixel' AND EXISTS(SELECT 1 FROM pixels x WHERE x.id=h.carrier_id)) OR
         (h.carrier_type='image' AND EXISTS(SELECT 1 FROM images x WHERE x.id=h.carrier_id)) OR
         (h.carrier_type='file'  AND EXISTS(SELECT 1 FROM files  x WHERE x.id=h.carrier_id)) OR
         (h.carrier_type='site'  AND EXISTS(SELECT 1 FROM sites  x WHERE x.id=h.carrier_id)));
       DELETE FROM visitors v WHERE NOT EXISTS(SELECT 1 FROM hits h WHERE h.visitor_id=v.id);`
    )
    .catch(() => {});
  const failed = results.filter((r) => r[0] === "FAIL");
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  await pool.end();
  process.exit(failed.length ? 1 : 0);
})();
