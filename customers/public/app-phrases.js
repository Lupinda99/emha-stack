// Anzeigename einer App im Satz: „in der Dokumentation“, „im Service Desk“, „im Bereich Wissen“, „die App Monitoring“.
// Der Name kommt aus der einen Liste (Browser stack.appName, Server @emha/stack-core/app-names) – hier steht nur, welches
// Verhältniswort mit Artikel dazu passt (TX-07: ein bloßer Anzeigename klingt im Satz holprig). Unbekannte Apps:
// „in der App <Name>“. Reine Funktion ohne DOM: window.appPhrases im Browser, require() in lib/onboarding.js und im Test.
(function (root) {
  "use strict";

  // Vorsilbe vor dem Namen im Dativ („… in/im …“).
  const IN = {
    dashboard: "in der", customers: "in der", tickets: "im", doku: "in der", runbooks: "in den", know: "im Bereich",
    emergency: "im", status: "im", lookup: "in der", share: "im", speak: "in den", labels: "in den", go: "in den",
    sites: "in den", portal: "im", settings: "in den",
  };

  function nameOf(slug) {
    if (root && root.stack && typeof root.stack.appName === "function") return root.stack.appName(slug);
    return require("@emha/stack-core/app-names").appName(slug);
  }
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // „in der Dokumentation“ / „im Service Desk“; mit start = true am Satzanfang („In der Dokumentation“).
  function inApp(slug, start) {
    const s = `${IN[slug] || "in der App"} ${nameOf(slug)}`;
    return start ? cap(s) : s;
  }
  // „die App Monitoring“ (Nominativ/Akkusativ, passt zu jedem Namen); start = true: „Die App Monitoring“.
  function theApp(slug, start) {
    const s = `die App ${nameOf(slug)}`;
    return start ? cap(s) : s;
  }

  const api = { inApp, theApp };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.appPhrases = api;
})(typeof window !== "undefined" ? window : globalThis);
