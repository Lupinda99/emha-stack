// All anonymous-by-design surfaces: short-code redirects, pixel/image/file delivery, the browser
// snippet t.js, the beacon + client + gps + conversion endpoints, and the public /datenschutz page.
// Everything here is reachable without SSO (Caddy's @public matcher), so every input is validated
// and the public POSTs are rate-limited. No handler ever 500s a tracking beacon — logging failures
// must never surface as a broken image or a failed redirect.
const express = require("express");
const { pool, getSetting } = require("../lib/db");
const { recordHit, resolveRecipient } = require("../lib/hits");
const { touchVisitor, touchVisitorById } = require("../lib/visitors");
const { sanitizeClient, sanitizeEngagement, parseJsonBody, isUuid } = require("../lib/client-data");
const { rateLimit } = require("../lib/ratelimit");
const { notFoundPage, interstitialPage, privacyPage } = require("../lib/pages");
const { BASE_URL, appendParam } = require("../lib/util");

const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

const DOWNLOAD_MIME_WHITELIST = new Set([
  "application/pdf", "text/plain", "text/csv", "image/png", "image/jpeg", "image/gif", "image/webp",
  "application/zip", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

function cors(res) {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
}
function noindex(res) {
  res.set("X-Robots-Tag", "noindex, nofollow");
}

const T_JS = `(function(){
  var s=document.currentScript, base="${BASE_URL}", key=s&&s.getAttribute("data-site")||"";
  function param(n){var m=new RegExp('[?&]'+n+'=([^&]+)').exec(location.search);return m?decodeURIComponent(m[1]):null;}
  function cookie(n){return (document.cookie.match(new RegExp('(?:^|; )'+n+'=([^;]+)'))||[])[1];}
  function uuid(){return (crypto.randomUUID?crypto.randomUUID():String(Math.random())+Date.now());}
  var sv=cookie("_gsv"); if(!sv){sv=uuid();try{document.cookie="_gsv="+sv+";path=/;max-age=34560000;SameSite=Lax"}catch(e){}}
  var gk=param("_gk")||cookie("_gk"); if(param("_gk")){try{document.cookie="_gk="+gk+";path=/;max-age=2592000;SameSite=Lax"}catch(e){}}
  var c=(function(){var n=navigator,sc=screen,co=n.connection||{};return{screen_w:sc.width,screen_h:sc.height,viewport_w:innerWidth,viewport_h:innerHeight,dpr:devicePixelRatio,tz:(Intl.DateTimeFormat().resolvedOptions().timeZone),lang:n.language,langs:n.languages,platform:n.platform,touch:"ontouchstart"in window,connection:co.effectiveType,dark:(matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches),cores:n.hardwareConcurrency,memory_gb:n.deviceMemory,cookies_enabled:n.cookieEnabled,dnt:n.doNotTrack==="1",sv:sv}})();
  var tok=null;
  fetch(base+"/api/beacon",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({site_key:key,event:"pageview",page_url:location.href,page_title:document.title,referrer:document.referrer,gk:gk,client:c})}).then(function(r){return r.json()}).then(function(d){tok=d&&d.hit_token}).catch(function(){});
  var start=Date.now(),maxScroll=0,clicks=0;
  addEventListener("scroll",function(){var h=document.body.scrollHeight-innerHeight;if(h>0)maxScroll=Math.max(maxScroll,Math.round(scrollY/h*100))},{passive:true});
  addEventListener("click",function(){clicks++},true);
  function flush(){if(!tok)return;try{navigator.sendBeacon(base+"/api/beacon/"+tok+"/engagement",new Blob([JSON.stringify({duration_ms:Date.now()-start,scroll_pct:maxScroll,clicks:clicks})],{type:"application/json"}))}catch(e){}}
  addEventListener("visibilitychange",function(){if(document.visibilityState==="hidden")flush()});
  addEventListener("pagehide",flush);
  window.goTrack=function(o){o=o||{};var t=gk||tok;if(!t)return;fetch(base+"/api/conversions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:t,value:o.value!=null?o.value:null,label:o.label||null})}).catch(function(){})};
})();`;

const INTERSTITIAL_JS = `(function(){
  var card=document.getElementById("go-card");
  if(!card)return;
  var target=card.dataset.target, token=card.dataset.token;
  function proceed(){window.location.replace(target)}
  var done=false; function once(){if(done)return;done=true;proceed()}
  setTimeout(once,300);
  try{
    var n=navigator,sc=screen,co=n.connection||{};
    var c={screen_w:sc.width,screen_h:sc.height,viewport_w:innerWidth,viewport_h:innerHeight,dpr:devicePixelRatio,tz:Intl.DateTimeFormat().resolvedOptions().timeZone,lang:n.language,langs:n.languages,platform:n.platform,touch:"ontouchstart"in window,connection:co.effectiveType,dark:(matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches),cores:n.hardwareConcurrency,memory_gb:n.deviceMemory,cookies_enabled:n.cookieEnabled,dnt:n.doNotTrack==="1"};
    fetch("/api/hits/"+token+"/client",{method:"POST",headers:{"Content-Type":"application/json"},keepalive:true,body:JSON.stringify({client:c})}).then(once).catch(once);
  }catch(e){once()}
})();`;

const GPS_JS = `(function(){
  var card=document.getElementById("go-card");
  if(!card)return;
  var target=card.dataset.target, token=card.dataset.token;
  function proceed(){window.location.href=target}
  function client(){try{var n=navigator,sc=screen,co=n.connection||{};return{screen_w:sc.width,screen_h:sc.height,viewport_w:innerWidth,viewport_h:innerHeight,dpr:devicePixelRatio,tz:Intl.DateTimeFormat().resolvedOptions().timeZone,lang:n.language,langs:n.languages,platform:n.platform,touch:"ontouchstart"in window,connection:co.effectiveType,dark:(matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches),cores:n.hardwareConcurrency,memory_gb:n.deviceMemory,cookies_enabled:n.cookieEnabled,dnt:n.doNotTrack==="1"}}catch(e){return null}}
  fetch("/api/hits/"+token+"/client",{method:"POST",headers:{"Content-Type":"application/json"},keepalive:true,body:JSON.stringify({client:client()})}).catch(function(){});
  document.getElementById("skip").addEventListener("click",proceed);
  document.getElementById("allow").addEventListener("click",function(){
    if(!("geolocation" in navigator))return proceed();
    navigator.geolocation.getCurrentPosition(function(pos){
      fetch("/api/hits/"+token+"/gps",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({lat:pos.coords.latitude,lng:pos.coords.longitude,accuracy:pos.coords.accuracy})}).catch(function(){}).finally(proceed);
    },function(){proceed()},{timeout:8000});
  });
})();`;

function mount(app) {
  const limiter = rateLimit(60);
  const jsonPub = express.json({ limit: "16kb" });

  // --- static browser scripts (CORS-open, cacheable) ---
  const serveJs = (body) => (req, res) => {
    cors(res);
    res.type("application/javascript").set("Cache-Control", "public, max-age=3600").send(body);
  };
  app.get("/t.js", serveJs(T_JS));
  app.get("/pixel.js", serveJs(T_JS));
  app.get("/interstitial.js", serveJs(INTERSTITIAL_JS));
  app.get("/gps-redirect.js", serveJs(GPS_JS));

  // --- conversions ---
  app.options("/api/conversions", (req, res) => {
    cors(res);
    res.status(204).end();
  });
  app.post("/api/conversions", limiter, jsonPub, async (req, res) => {
    cors(res);
    try {
      const b = req.body || {};
      const token = typeof b.token === "string" ? b.token : "";
      if (!token) return res.status(400).json({ error: "token fehlt" });
      const { rows } = await pool.query("SELECT id FROM hits WHERE token = $1", [token]);
      if (rows.length === 0) return res.status(404).json({ error: "unbekannter Treffer" });
      let value = null;
      if (b.value !== undefined && b.value !== null) {
        value = Number(b.value);
        if (!Number.isFinite(value)) return res.status(400).json({ error: "ungültiger Wert" });
      }
      const label = typeof b.label === "string" ? b.label.slice(0, 200) : null;
      await pool.query("INSERT INTO conversions (hit_id, value, label) VALUES ($1, $2, $3)", [rows[0].id, value, label]);
      res.status(201).json({ ok: true });
    } catch {
      res.status(500).json({ error: "Fehler" });
    }
  });

  // --- beacon (site pageviews from customer domains) ---
  app.options("/api/beacon", (req, res) => {
    cors(res);
    res.status(204).end();
  });
  app.post("/api/beacon", limiter, jsonPub, async (req, res) => {
    cors(res);
    try {
      const b = req.body || {};
      const siteKey = typeof b.site_key === "string" ? b.site_key : "";
      if (!siteKey) return res.status(400).json({ error: "site_key fehlt" });
      const { rows } = await pool.query("SELECT id FROM sites WHERE site_key = $1 AND archived_at IS NULL", [siteKey]);
      if (rows.length === 0) return res.status(404).json({ error: "unbekannte Website" });
      const client = sanitizeClient(b.client);
      let visitorId = null;
      if (client && client.sv) visitorId = await touchVisitorById(pool, { id: client.sv, ip: req.ip || null });
      let sourceHitId = null;
      if (typeof b.gk === "string" && b.gk) {
        const g = await pool.query("SELECT id FROM hits WHERE token = $1", [b.gk]);
        if (g.rows.length) sourceHitId = g.rows[0].id;
      }
      const hit = await recordHit(pool, {
        req, res, carrierType: "site", carrierId: rows[0].id, event: "pageview",
        visitorId, setCookie: false,
        extra: {
          client,
          page_url: typeof b.page_url === "string" ? b.page_url.slice(0, 2048) : null,
          page_title: typeof b.page_title === "string" ? b.page_title.slice(0, 500) : null,
          referrer: typeof b.referrer === "string" && b.referrer ? b.referrer.slice(0, 2048) : null,
          referrer_host: (() => {
            try {
              return b.referrer ? new URL(b.referrer).hostname : null;
            } catch {
              return null;
            }
          })(),
          source_hit_id: sourceHitId,
        },
      });
      res.status(201).json({ hit_token: hit.token });
    } catch {
      res.status(500).json({ error: "Fehler" });
    }
  });

  app.post("/api/beacon/:token/engagement", limiter, jsonPub, async (req, res) => {
    cors(res);
    try {
      const eng = sanitizeEngagement(req.body);
      if (!eng) return res.status(204).end();
      await pool.query("UPDATE hits SET engagement = $1 WHERE token = $2 AND occurred_at > now() - interval '1 hour'", [JSON.stringify(eng), req.params.token]);
      res.status(204).end();
    } catch {
      res.status(204).end();
    }
  });

  app.post("/api/hits/:token/client", limiter, jsonPub, async (req, res) => {
    cors(res);
    try {
      const b = req.body || {};
      const client = sanitizeClient(b.client);
      if (client) await pool.query("UPDATE hits SET client = $1 WHERE token = $2 AND occurred_at > now() - interval '1 hour'", [JSON.stringify(client), req.params.token]);
      res.status(204).end();
    } catch {
      res.status(204).end();
    }
  });

  app.post("/api/hits/:token/gps", limiter, jsonPub, async (req, res) => {
    try {
      const b = req.body || {};
      const lat = Number(b.lat);
      const lng = Number(b.lng);
      const accuracy = b.accuracy != null ? Number(b.accuracy) : null;
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
        return res.status(400).json({ error: "ungültige Koordinaten" });
      }
      const { rowCount } = await pool.query(
        "UPDATE hits SET gps_lat = $1, gps_lng = $2, gps_accuracy_m = $3, gps_captured_at = now() WHERE token = $4",
        [lat, lng, Number.isFinite(accuracy) ? accuracy : null, req.params.token]
      );
      if (rowCount === 0) return res.status(404).json({ error: "unbekannter Treffer" });
      res.status(204).end();
    } catch {
      res.status(500).json({ error: "Fehler" });
    }
  });

  // --- pixel delivery ---
  app.get("/px/:tokenpng", async (req, res) => {
    res.set("Content-Type", "image/png");
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    res.set("Pragma", "no-cache");
    try {
      const token = String(req.params.tokenpng).replace(/\.png$/i, "");
      const { rows } = await pool.query("SELECT id FROM pixels WHERE token = $1 AND archived_at IS NULL", [token]);
      if (rows.length > 0) await recordHit(pool, { req, res, carrierType: "pixel", carrierId: rows[0].id, event: "open" });
    } catch {
      // never let a logging failure surface as a broken image
    }
    res.send(TRANSPARENT_PNG);
  });

  // --- tracked image delivery ---
  app.get("/i/:tokenext", async (req, res) => {
    try {
      const raw = String(req.params.tokenext);
      const token = raw.replace(/\.[a-z0-9]+$/i, "");
      const { rows } = await pool.query("SELECT * FROM images WHERE token = $1 AND archived_at IS NULL", [token]);
      if (rows.length > 0) {
        await recordHit(pool, { req, res, carrierType: "image", carrierId: rows[0].id, event: "view" }).catch(() => {});
        const fs = require("fs");
        res.set("Content-Type", rows[0].mime);
        res.set("Cache-Control", "no-store, private");
        return fs.createReadStream(rows[0].storage_path).on("error", () => res.end(TRANSPARENT_PNG)).pipe(res);
      }
    } catch {
      // fall through to the transparent png (anti-probe: unknown token looks like a normal image)
    }
    res.set("Content-Type", "image/png").set("Cache-Control", "no-store, private").send(TRANSPARENT_PNG);
  });

  // --- tracked file delivery ---
  app.get("/f/:token/:filename", async (req, res) => {
    try {
      const { rows } = await pool.query("SELECT * FROM files WHERE token = $1 AND archived_at IS NULL", [req.params.token]);
      if (rows.length === 0) {
        noindex(res);
        return res.status(404).send(notFoundPage());
      }
      await recordHit(pool, { req, res, carrierType: "file", carrierId: rows[0].id, event: "download" }).catch(() => {});
      const fs = require("fs");
      const mime = DOWNLOAD_MIME_WHITELIST.has(rows[0].mime) ? rows[0].mime : "application/octet-stream";
      const safeName = String(rows[0].filename).replace(/[^\w.\- ]+/g, "_");
      res.set("Content-Type", mime);
      res.set("Content-Disposition", `attachment; filename="${safeName}"`);
      res.set("X-Content-Type-Options", "nosniff");
      res.set("Cache-Control", "no-store, private");
      fs.createReadStream(rows[0].storage_path).on("error", () => res.status(404).end()).pipe(res);
    } catch {
      noindex(res);
      res.status(404).send(notFoundPage());
    }
  });

  // --- privacy page ---
  app.get("/datenschutz", async (req, res) => {
    try {
      res.type("html").send(privacyPage(await getSetting("privacy_text", "")));
    } catch {
      res.type("html").send(privacyPage(""));
    }
  });
}

// The short-code redirect is registered LAST (after the SPA static + every /api admin router) so
// it can never shadow them. server.js calls this after all other mounts.
function mountCatchAll(app) {
  app.get("/:code", async (req, res) => {
    try {
      const { rows } = await pool.query("SELECT * FROM links WHERE short_code = $1", [req.params.code]);
      const link = rows[0];
      if (!link || link.archived_at || (link.expires_at && new Date(link.expires_at) <= new Date())) {
        noindex(res);
        return res.status(404).send(notFoundPage());
      }
      const hit = await recordHit(pool, {
        req, res, carrierType: "link", carrierId: link.id, event: "click",
        extra: {
          utm_source: req.query.utm_source ? String(req.query.utm_source) : link.utm_source,
          utm_medium: req.query.utm_medium ? String(req.query.utm_medium) : link.utm_medium,
          utm_campaign: req.query.utm_campaign ? String(req.query.utm_campaign) : link.utm_campaign,
          utm_term: req.query.utm_term ? String(req.query.utm_term) : link.utm_term,
          utm_content: req.query.utm_content ? String(req.query.utm_content) : link.utm_content,
        },
      });
      const targetWithToken = appendParam(link.target_url, "_gk", hit.token);
      noindex(res);
      if (link.capture_mode === "gps") return res.send(interstitialPage({ target: targetWithToken, token: hit.token, mode: "gps" }));
      if (link.capture_mode === "beacon") return res.send(interstitialPage({ target: targetWithToken, token: hit.token, mode: "beacon" }));
      res.redirect(302, targetWithToken);
    } catch {
      noindex(res);
      res.status(404).send(notFoundPage());
    }
  });
}

module.exports = { mount, mountCatchAll };
