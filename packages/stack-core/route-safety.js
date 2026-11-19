// Zwei Bausteine gegen zwei Dinge, die Express 4 von sich aus nicht kann: eine Anfrage, die bei
// einer abgelehnten Zusage im async-Handler stillschweigend haengen bleibt, und eine Fehlerantwort,
// die Interna nach aussen traegt.
//
// Bewusst ein eigenes Modul statt wie in den uebrigen Diensten direkt in server.js: server.js
// oeffnet beim Require sofort den Port und ist damit nicht testbar — und an der ersten Zusicherung
// unten haengt hier die Einmaligkeit eines Geheimnisses, die will ich nicht bloss behaupten.

// Umhuellt app.get/post/put/patch/delete. EINMAL aufzurufen, bevor die erste Route registriert
// wird.
//
// Die entscheidende Eigenschaft, und genau deshalb getestet: ein SYNCHRONER Handler bleibt
// synchron. h(req, res, next) wird unveraendert und sofort aufgerufen und laeuft vollstaendig
// durch, bevor Promise.resolve ueberhaupt gebaut wird — es wird kein await in den Handler
// eingezogen und keine Mikrotask-Grenze in seinen Ablauf gelegt. Fuer pass heisst das: der
// Lese-und-Loesch-Block in secrets.reveal() (better-sqlite3, synchron) behaelt seinen
// unterbrechungsfreien Ablauf, zwei gleichzeitige Abrufe koennen sich also weiterhin nicht
// ueberholen. Nur das .catch(next) fuer eine abgelehnte Zusage laeuft spaeter — und das gibt es
// bei einem synchronen Handler gar nicht. Wirft ein synchroner Handler, fliegt der Fehler wie
// bisher synchron heraus, und Express' eigener try/catch reicht ihn an die Fehler-Middleware.
//
// Handler mit vier Parametern (Fehler-Middleware) werden nicht angefasst, und ein Aufruf ohne
// Handler bleibt unveraendert — app.get("name") ist in Express auch der Lesezugriff auf eine
// Einstellung.
function wrapRouteMethods(app, methods = ["get", "post", "put", "patch", "delete"]) {
  for (const method of methods) {
    const original = app[method].bind(app);
    app[method] = (routePath, ...handlers) => {
      const wrapped = handlers.map((h) =>
        typeof h === "function" && h.length < 4
          ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
          : h
      );
      return original(routePath, ...wrapped);
    };
  }
  return app;
}

// Zentrale Fehler-Middleware (vierstellige Signatur, als letztes zu registrieren, wie Express es
// verlangt).
//
// Gibt NIEMALS etwas aus dem Fehlerobjekt nach aussen — weder err.message noch Name, Code oder
// Stack. Was hier ankommt, hat keine Route in eine eigene klare Meldung uebersetzt; es enthaelt
// also Interna (Dateipfade, Stackfragmente, Bibliotheks-Details) und kann in pass im schlimmsten
// Fall etwas ueber ein Geheimnis, seine Existenz oder die Zahl der Fehlversuche verraten. Nach
// aussen gehen deshalb nur zwei feste Texte, die von der Fehlerursache unabhaengig sind. Ein
// echtes 4xx aus err.status (der Rumpf-Parser von express.json setzt das) bleibt erhalten, damit
// nicht jede fehlerhafte Anfrage zu einem 500 verflacht.
function errorHandler(err, req, res, next) {
  console.error("Unhandled route error:", err);
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err && err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = status === 500 ? "Ein interner Fehler ist aufgetreten." : "Ungültige Anfrage.";
  const accept = req.get ? req.get("accept") || "" : "";
  const contentType = req.get ? req.get("content-type") || "" : "";
  const wantsJson =
    String(req.path || "").startsWith("/api") ||
    accept.includes("application/json") ||
    contentType.includes("application/json");
  if (wantsJson) return res.status(status).json({ error: message });
  res.status(status).type("text/plain").send(message);
}

module.exports = { wrapRouteMethods, errorHandler };
