// Übergabe aus dem Assistenten (Paket P5): eine App öffnet mit vorbefüllten Feldern, weil der
// Assistent einer anderen App („Wissenseintrag aus der Lösung anlegen", „Etikett drucken") sie als
// Übergabe vorgeschlagen hat. Die Ziel-App liest ihre Adresse mit stackHandoff.read(), befüllt ihr
// Formular und zeigt mit stackHandoff.showNotice() „Vorbefüllt aus …". Gespeichert wird NICHTS
// ohne Klick des Menschen — das hier befüllt nur.
//
// Die Adresse baut der Server der absendenden App (customers/client/assistant-handoff.js); sie
// trägt immer `from=<app>[:<bezug>]`. Gelesen wird deshalb NUR mit gültigem `from`: Deep-Links, die
// schon heute `?title=` oder `?customer=` nutzen (Kundenkontext der Shell, Cockpit-Links), bleiben
// unberührt. Jedes Feld wird einzeln geprüft (Muster, Länge, einzeilig); was nicht passt, fällt
// weg — es wird nie gekürzt.
//
//   const h = stackHandoff.read();               // { from: {app, ref} | null, values: {…} }
//   if (h.from) { …Felder aus h.values befüllen…; stackHandoff.showNotice(h.from, anchorElement); }
(function (root) {
  "use strict";

  const LIMITS = { title: 200, text: 600 };
  const STRICT = {
    customer: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
    ticket: /^[1-9]\d{0,8}$/,
    device: /^[gr][1-9]\d{0,9}$/,
  };
  const FROM_RE = /^([a-z0-9-]{2,20})(?::([A-Za-z0-9._-]{1,40}))?$/;

  function oneLine(value) {
    return String(value == null ? "" : value)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function paramsOf(search, hash) {
    const out = new URLSearchParams(String(search || "").replace(/^\?/, ""));
    const h = String(hash || "");
    const q = h.indexOf("?");
    if (q >= 0) for (const [k, v] of new URLSearchParams(h.slice(q + 1))) out.set(k, v);
    return out;
  }

  // { from, values } aus Query (und Hash-Query). Ohne gültiges `from`: leer.
  function read(search, hash) {
    if (search === undefined && typeof location !== "undefined") search = location.search;
    if (hash === undefined && typeof location !== "undefined") hash = location.hash;
    const params = paramsOf(search, hash);
    const m = FROM_RE.exec(params.get("from") || "");
    if (!m) return { from: null, values: {} };
    const values = {};
    for (const key of Object.keys(LIMITS)) {
      const v = oneLine(params.get(key));
      if (v && v.length <= LIMITS[key]) values[key] = v;
    }
    for (const [key, re] of Object.entries(STRICT)) {
      const raw = params.get(key);
      if (raw !== null && re.test(raw.trim()) && !/[\r\n\t\s]/.test(raw.trim())) values[key] = key === "device" ? raw.trim().toLowerCase() : raw.trim();
    }
    return { from: { app: m[1], ref: m[2] || "" }, values };
  }

  // Beschriftung der Herkunft: Anzeigename der App (window.stack.appName) plus Bezug.
  function sourceLabel(from, appName) {
    if (!from) return "";
    if (from.app === "assistant") return "dem Assistenten";
    const name = typeof appName === "function" ? appName(from.app) : from.app;
    return from.ref ? `${name} · ${from.ref}` : name;
  }

  let lastNotice = null;

  // Hinweiszeile vor `anchor` (ein vorhandener Hinweis wird ersetzt). Der Text kommt per
  // textContent — nie als Markup aus der Adresse.
  function showNotice(from, anchor, opts) {
    if (!from || !anchor) return null;
    const o = opts || {};
    const doc = o.doc || (typeof document !== "undefined" ? document : null);
    if (!doc || typeof anchor.before !== "function") return null;
    const appName = o.appName || (root.stack && root.stack.appName);
    if (lastNotice) lastNotice.remove();
    const node = doc.createElement("p");
    node.className = "callout";
    node.setAttribute("role", "status");
    node.setAttribute("data-handoff-notice", "");
    const strong = doc.createElement("strong");
    strong.textContent = sourceLabel(from, appName);
    node.append("Vorbefüllt aus ", strong, ". Bitte prüfen und ergänzen — gespeichert wird erst mit deinem Klick.");
    anchor.before(node);
    lastNotice = node;
    return node;
  }

  const api = { read, sourceLabel, showNotice, LIMITS };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.stackHandoff = api;
})(typeof window !== "undefined" ? window : globalThis);
