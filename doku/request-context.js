// request_id / session_id / source_ip je Anfrage (Masterplan Kap. 112, 158).
//
// Die request_id kommt von Caddy (header_up X-Request-Id {http.request.uuid}) und wird hier nur
// durchgereicht; fehlt sie — etwa bei einem direkten Aufruf im Netz `edge` —, wird eine erzeugt, damit
// jede Logzeile und jeder Verlaufseintrag eine hat. Sie geht als Antwort-Header zurück, so dass ein
// Techniker die ID aus den Entwicklerwerkzeugen ablesen und im Verlauf danach suchen kann.
//
// session_id ist bewusst ein Hash der Authentik-Nutzer-ID und nicht der Cookie: der Verlauf soll
// erkennen lassen, dass zwei Einträge aus derselben Sitzung stammen, ohne dass aus dem Verlauf
// je eine Sitzung übernommen werden könnte (Kap. 155.11).
//
// Der Kontext liegt in einem AsyncLocalStorage statt nur an req: logAudit() hat an 49 Stellen
// kein req in der Hand (und in agent-api.js einen Agenten statt eines Nutzers). So bekommt jeder
// Verlaufseintrag die Anfragekennung, ohne dass eine einzige Aufrufstelle angefasst werden muss —
// und ohne dass eine vergessene Stelle stillschweigend ohne Kennung schreibt.
const crypto = require("crypto");
const { AsyncLocalStorage } = require("async_hooks");

const store = new AsyncLocalStorage();

function contextOf(req) {
  const rid = String(req.get("x-request-id") || "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64)
    || crypto.randomBytes(8).toString("hex");
  // Caddy setzt X-Forwarded-For; der erste Eintrag ist der Client. req.ip ist ohne trust proxy
  // immer die Caddy-Adresse und deshalb nur der Rückfall.
  const xff = String(req.get("x-forwarded-for") || "").split(",")[0].trim();
  const uid = String(req.get("x-authentik-uid") || "");
  return {
    requestId: rid,
    sourceIp: (xff || req.ip || "").slice(0, 45),
    sessionId: uid ? crypto.createHash("sha256").update(uid).digest("hex").slice(0, 16) : "",
  };
}

function middleware(req, res, next) {
  req.ctx = contextOf(req);
  res.set("X-Request-Id", req.ctx.requestId);
  store.run(req.ctx, () => next());
}

// Der Kontext der gerade laufenden Anfrage — oder leer, wenn keine läuft (Timer, Startup).
function current() {
  return store.getStore() || { requestId: "", sourceIp: "", sessionId: "" };
}

// Same-Origin-Prüfung für ändernde Anfragen (Audit 2026-09-23, Muster aus settings/server.js).
// Sec-Fetch-Site kann eine Webseite nicht fälschen (Forbidden Header); fehlt er (alter Browser,
// Werkzeug), muss Origin zum Host passen, den Caddy weiterreicht. Ohne beides: abgelehnt.
function sameOrigin(req) {
  const site = String(req.get("sec-fetch-site") || "").toLowerCase();
  if (site) return site === "same-origin";
  const origin = req.get("origin");
  if (!origin) return false;
  try {
    const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
    return !!host && new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

module.exports = { contextOf, middleware, current, sameOrigin };
