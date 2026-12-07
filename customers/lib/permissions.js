// Rechte im Kundenstamm aus den Rollen der Einstellungen (Nutzerwunsch 2026-09-25). Katalog und
// Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// Wie in tickets: EINE Tabelle Methode + Pfad → Recht vor allen Routen. Was hier nicht steht,
// bleibt wie es war (Lesen für alle mit App-Zugang; Papierkorb endgültig leeren, Abgleich,
// Zusatzfeld-Katalog und Einstellungen weiter nur für Admins über requireAdmin).
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const LOCKED_MESSAGE = "Die Rechteverwaltung (Einstellungen) ist gerade nicht erreichbar. Ändern ist vorübergehend gesperrt, bitte gleich noch einmal versuchen.";
const LABELS = new Map(PERMS.CATALOG.flatMap((a) => a.groups.flatMap((g) => g.perms.map((p) => [p.key, p.label]))));

const RULES = [
  [/^POST$/, /^\/api\/customers$/, "customers.anlegen"],
  [/^(PUT|DELETE)$/, /^\/api\/customers\/[^/]+\/(logo|custom-fields|automation|groups)$/, "customers.bearbeiten"],
  // P4 Kundengruppen: Katalog pflegen wie Stammdaten bearbeiten (kein neues Recht); Lesen für alle mit App-Zugang.
  [/^(POST|PATCH|DELETE)$/, /^\/api\/groups(\/[^/]+)?$/, "customers.bearbeiten"],
  [/^PUT$/, /^\/api\/customers\/[^/]+$/, "customers.bearbeiten"],
  [/^DELETE$/, /^\/api\/customers\/[^/]+$/, "customers.deaktivieren"],
  [/^POST$/, /^\/api\/customers\/[^/]+\/restore$/, "customers.deaktivieren"],
  [/^POST$/, /^\/api\/customers\/[^/]+\/merge(-preview)?$/, "customers.zusammenfuehren"],
  [/^POST$/, /^\/api\/contacts\/[^/]+\/(invite|revoke-sessions)$/, "customers.portal"],
  [/^GET$/, /^\/api\/contacts\/[^/]+\/activity(\.csv)?$/, "customers.portal"],
  // P9 portal-eins: Abschnittsschalter (Status/Dateien) des Kundenportals.
  [/^PUT$/, /^\/api\/customers\/[^/]+\/portal-sections$/, "customers.portal"],
  [/^POST$/, /^\/api\/customers\/[^/]+\/contacts$/, "customers.kontakte"],
  [/^(PUT|DELETE)$/, /^\/api\/contacts\/[^/]+$/, "customers.kontakte"],
  [/^(POST|PUT|DELETE)$/, /^\/api\/tags(\/[^/]+)?$/, "customers.tags-neu"],
  [/^POST$/, /^\/api\/import$/, "customers.import"],
  // Tiefe-Runde 2026-09-26. Massenaktionen prüfen ihr Recht je Aktion im Handler (server.js).
  [/^POST$/, /^\/api\/contacts\/import$/, "customers.import"],
  [/^PUT$/, /^\/api\/customers\/[^/]+\/billing$/, "customers.abrechnung"],
  [/^GET$/, /^\/api\/contacts\/export\.csv$/, "customers.export"],
  [/^GET$/, /^\/api\/contacts\/[^/]+\/auskunft$/, "customers.auskunft"],
  [/^POST$/, /^\/api\/contacts\/[^/]+\/(restore|merge|merge-preview)$/, "customers.kontakte"],
];

// Express routet ohne Groß-/Kleinschreibung und mit Schrägstrich am Ende — die Tabelle muss
// denselben Pfad sehen (Review 2026-09-25). Groß-/Kleinschreibung einer uuid ist egal.
function normPath(p) {
  return String(p || "").toLowerCase().replace(/\/+$/, "") || "/";
}

function ruleFor(method, path) {
  const np = normPath(path);
  for (const [m, p, key] of RULES) if (m.test(method) && p.test(np)) return key;
  return null;
}

function permissionMiddleware(authUser) {
  return async (req, res, next) => {
    const p = normPath(req.path);
    if (!p.startsWith("/api/") || p.startsWith("/api/internal/") || p.startsWith("/api/console/")) return next();
    try {
      const u = authUser(req);
      // Mit Authentik-Uid (Kundenkreis je Benutzer: Zeile gilt nur bei passender Uid). req.permAnswer reicht die
      // Antwort an den Kundenkreis-Riegel (stack-scope) weiter: eine Abfrage je Anfrage.
      const answer = u.isAdmin ? null : await PERMS.permissionsFor(u.username, PERMS.uidOf(req));
      req.permAnswer = answer;
      req.perms = answer ? answer.permissions : new Set(PERMS.ALL_KEYS);
      const key = ruleFor(req.method, p);
      if (key && !req.perms.has(key)) {
        // Fail-closed (lib/stack-perms.js): ohne Auskunft der Einstellungen ist Ändern gesperrt --
        // das ist ein vorübergehender Zustand, kein fehlendes Recht, also 503 mit Klartext.
        if (PERMS.isLocked(answer)) return res.status(503).json({ error: LOCKED_MESSAGE, permission: key });
        return res.status(403).json({ error: `Dafür fehlt das Recht „${LABELS.get(key) || key}“.`, permission: key });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { permissionMiddleware, ruleFor, PERMS };
