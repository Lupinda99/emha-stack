// Handbuch (Nutzerwunsch 2026-09-25): Anleitung für Mitarbeiter, Administratoren und Kunden,
// bewusst getrennt von den Wissenseinträgen. Die Kapitel liegen als Markdown im Repo
// (know/handbuch/*.md) und kommen mit dem Image — versioniert mit dem Code, bei jeder
// Neuinstallation dabei, keine Datenbank. Geladen und gerendert wird einmal beim Start.
//
// Kopf je Datei (zwischen zwei "---"-Zeilen, "schlüssel: wert"):
//   titel        Pflicht, Überschrift und Eintrag im Inhaltsverzeichnis
//   teil         Pflicht, einer aus PARTS
//   reihenfolge  Pflicht, Zahl innerhalb des Teils
//   kurz         Pflicht, ein Satz für Übersicht und Suche
//   zielgruppe   intern | admin | kunde (Vorgabe intern); "kunde" = Sie-Form, zum Weitergeben
//
// Besondere Schreibweisen im Text:
//   {{MARKE}}               Name der Installation (BRAND_NAME) — nie einen Markennamen fest schreiben
//   [Text](app:tickets#/board)  Link in eine App des Stacks (https://tickets.<DOMAIN>/#/board)
//   [Text](app:dashboard)       die Übersicht auf der Basisdomain
//   [Text](kapitel:slug#anker)  anderes Kapitel dieses Handbuchs
//   > [!warnung] …          Hinweiskasten (auch [!tipp], [!gefahr]); ohne Marke ein normaler Kasten
const fs = require("fs");
const path = require("path");
const { Marked } = require("marked");

const PARTS = [
  { key: "einstieg", title: "Einstieg" },
  { key: "ablaeufe", title: "Abläufe im Alltag" },
  { key: "apps", title: "Die Apps im Einzelnen" },
  { key: "verwaltung", title: "Verwaltung" },
  { key: "kunden", title: "Für Kunden" },
];
const PART_KEYS = new Set(PARTS.map((p) => p.key));
const AUDIENCES = { intern: "Mitarbeiter", admin: "Administratoren", kunde: "Kunden" };

// Slugs der Apps, auf die ein app:-Link zeigen darf (Hostname = Slug, außer dashboard = Basisdomain).
const APP_SLUGS = new Set([
  "dashboard", "customers", "tickets", "doku", "runbooks", "know", "emergency", "status", "lookup",
  "pass", "share", "speak", "convert", "labels", "go", "sites", "profile", "settings", "portal",
]);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Rückwärts zu escapeHtml (und was marked selbst maskiert): Überschriften als reiner Text, weil
// der Browser sie beim Einsetzen ohnehin maskiert.
function decodeEntities(str) {
  return String(str)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

// Überschrift → Anker. Umlaute ausgeschrieben, damit Anker lesbar und stabil bleiben.
function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/<[^>]*>/g, "")
    .replace(/&[a-z#0-9]+;/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Für die Suche: Groß-/Kleinschreibung und Umlaut-Schreibweise egal ("prufung" findet "Prüfung").
function foldText(text) {
  return String(text)
    .toLowerCase()
    .replace(/ä/g, "a").replace(/ö/g, "o").replace(/ü/g, "u").replace(/ß/g, "ss")
    .normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function parseFrontmatter(source, file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  if (!m) throw new Error(`${file}: Kopfbereich (---) fehlt`);
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim()) continue;
    const idx = line.indexOf(":");
    if (idx < 0) throw new Error(`${file}: Zeile ohne Doppelpunkt im Kopf: ${line}`);
    meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { meta, body: source.slice(m[0].length) };
}

function validateMeta(meta, file) {
  const errors = [];
  if (!meta.titel) errors.push("titel fehlt");
  if (!PART_KEYS.has(meta.teil)) errors.push(`teil "${meta.teil}" unbekannt`);
  if (!/^\d+$/.test(meta.reihenfolge || "")) errors.push("reihenfolge muss eine Zahl sein");
  if (!meta.kurz) errors.push("kurz fehlt");
  const audience = meta.zielgruppe || "intern";
  if (!AUDIENCES[audience]) errors.push(`zielgruppe "${audience}" unbekannt`);
  if (errors.length) throw new Error(`${file}: ${errors.join(", ")}`);
}

function appUrl(target, domain) {
  // target: "tickets", "tickets#/board", "doku/?x=1#/kunden"
  const m = /^([a-z]+)(.*)$/.exec(target);
  if (!m || !APP_SLUGS.has(m[1])) return null;
  if (m[2] && !/^[/#?]/.test(m[2])) return null;
  const host = m[1] === "dashboard" ? domain : `${m[1]}.${domain}`;
  let rest = m[2] || "/";
  if (!rest.startsWith("/")) rest = "/" + rest;
  return `https://${host}${rest}`;
}

// Baut einen Markdown-Renderer für eine Installation. Links werden hier umgeschrieben; was sich
// nicht auflösen lässt, landet in `problems` (der Test verlangt eine leere Liste).
function createRenderer({ domain, problems }) {
  const marked = new Marked({ gfm: true });
  let headings = [];
  let currentFile = "";
  const usedIds = new Map();

  function uniqueId(base) {
    const n = usedIds.get(base) || 0;
    usedIds.set(base, n + 1);
    return n === 0 ? base : `${base}-${n + 1}`;
  }

  function resolveHref(href) {
    if (href.startsWith("app:")) {
      const url = appUrl(href.slice(4), domain);
      if (!url) problems.push(`${currentFile}: unbekannte App in Link "${href}"`);
      return { url: url || "#", external: false, kapitel: null };
    }
    if (href.startsWith("kapitel:")) {
      const [slug, anchor] = href.slice(8).split("#");
      return { url: `/handbuch/${slug}${anchor ? "#" + anchor : ""}`, external: false, kapitel: { slug, anchor } };
    }
    if (/^https?:\/\//.test(href)) return { url: href, external: true, kapitel: null };
    if (href.startsWith("#")) return { url: href, external: false, kapitel: null };
    problems.push(`${currentFile}: Link "${href}" weder app:, kapitel:, https: noch #anker`);
    return { url: "#", external: false, kapitel: null };
  }

  const pendingKapitelLinks = [];

  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const level = Math.min(depth + 2, 6); // Seite: h1 „Handbuch“, Kapiteltitel h2, "#" im Kapitel = h3
        const id = uniqueId(slugify(inner) || "abschnitt");
        if (depth === 1) headings.push({ id, title: decodeEntities(inner.replace(/<[^>]*>/g, "")) });
        return `<h${level} id="${id}">${inner}</h${level}>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const r = resolveHref(href);
        if (r.kapitel) pendingKapitelLinks.push({ file: currentFile, ...r.kapitel });
        const t = title ? ` title="${escapeHtml(title)}"` : "";
        const ext = r.external ? ' target="_blank" rel="noopener noreferrer"' : "";
        return `<a href="${escapeHtml(r.url)}"${t}${ext}>${inner}</a>`;
      },
      blockquote({ tokens }) {
        let body = this.parser.parse(tokens);
        let kind = "";
        body = body.replace(/^<p>\[!(tipp|warnung|gefahr|hinweis)\]\s*/i, (m0, k) => {
          kind = k.toLowerCase();
          return "<p>";
        });
        const cls = { warnung: " callout-warn", gefahr: " callout-danger", tipp: " callout-ok" }[kind] || "";
        return `<div class="callout${cls}">${body}</div>\n`;
      },
      table(token) {
        const head = token.header
          .map((cell) => `<th scope="col">${this.parser.parseInline(cell.tokens)}</th>`)
          .join("");
        const rows = token.rows
          .map((row) => `<tr>${row.map((cell) => `<td>${this.parser.parseInline(cell.tokens)}</td>`).join("")}</tr>`)
          .join("\n");
        return `<div class="hb-table-wrap"><table class="data-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>\n`;
      },
    },
  });

  return {
    render(file, body) {
      currentFile = file;
      headings = [];
      usedIds.clear();
      const html = marked.parse(body);
      return { html, headings };
    },
    pendingKapitelLinks,
  };
}

// Reiner Text eines Kapitels für die Suche, aufgeteilt in Abschnitte je "#"-Überschrift. Anker und
// Titel kommen aus den Überschriften des Renderers (gleiche Reihenfolge), damit ein Suchtreffer
// immer auf einen Anker zeigt, den es auf der Seite wirklich gibt.
function sectionsOf(body, chapterTitle, headings) {
  const sections = [];
  let current = { id: "", title: chapterTitle, lines: [] };
  let index = 0;
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const h = !inFence && /^#\s+(.+)$/.exec(line);
    if (h) {
      sections.push(current);
      const heading = headings[index++] || { id: "", title: h[1] };
      current = { id: heading.id, title: heading.title, lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);
  return sections
    .map((s) => ({
      id: s.id,
      title: s.title,
      text: s.lines
        .map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, "").replace(/^\s*>\s?/, ""))
        .join(" ")
        .replace(/<[^>]*>/g, " ")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[!\w+\]/g, " ")
        .replace(/[*`_]/g, "")
        .replace(/\|?\s*-{3,}\s*\|?/g, " ")
        .replace(/[|#]/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    }))
    .filter((s) => s.text || s.id);
}

function loadHandbook(dir, { brandName, domain }) {
  const problems = [];
  const renderer = createRenderer({ domain, problems });
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  const chapters = [];
  const seen = new Set();
  for (const file of files) {
    const slug = file.replace(/\.md$/, "");
    if (!/^[a-z0-9-]+$/.test(slug)) throw new Error(`${file}: Dateiname nur a-z, 0-9 und Bindestrich`);
    const raw = fs.readFileSync(path.join(dir, file), "utf8");
    const { meta, body: rawBody } = parseFrontmatter(raw, file);
    validateMeta(meta, file);
    if (seen.has(slug)) throw new Error(`${file}: doppelter Slug`);
    seen.add(slug);
    // Fürs HTML maskiert; Suche und Titel bleiben reiner Text (der Browser maskiert dort selbst).
    const { html, headings } = renderer.render(file, rawBody.replace(/\{\{MARKE\}\}/g, escapeHtml(brandName)));
    const body = rawBody.replace(/\{\{MARKE\}\}/g, brandName);
    const title = meta.titel.replace(/\{\{MARKE\}\}/g, brandName);
    chapters.push({
      slug,
      title,
      part: meta.teil,
      order: Number(meta.reihenfolge),
      summary: meta.kurz.replace(/\{\{MARKE\}\}/g, brandName),
      audience: meta.zielgruppe || "intern",
      html,
      headings,
      sections: sectionsOf(body, title, headings),
      body,
    });
  }
  const partIndex = new Map(PARTS.map((p, i) => [p.key, i]));
  chapters.sort((a, b) => partIndex.get(a.part) - partIndex.get(b.part) || a.order - b.order || a.slug.localeCompare(b.slug));
  const bySlug = new Map(chapters.map((c) => [c.slug, c]));
  for (const link of renderer.pendingKapitelLinks) {
    const target = bySlug.get(link.slug);
    if (!target) problems.push(`${link.file}: Kapitel "${link.slug}" gibt es nicht`);
    else if (link.anchor && !target.headings.some((h) => h.id === link.anchor)) {
      problems.push(`${link.file}: Anker "#${link.anchor}" in Kapitel "${link.slug}" gibt es nicht`);
    }
  }
  chapters.forEach((c, i) => {
    c.prev = i > 0 ? { slug: chapters[i - 1].slug, title: chapters[i - 1].title } : null;
    c.next = i < chapters.length - 1 ? { slug: chapters[i + 1].slug, title: chapters[i + 1].title } : null;
  });
  return { chapters, bySlug, problems };
}

function tableOfContents(hb) {
  return PARTS.map((p) => ({
    key: p.key,
    title: p.title,
    chapters: hb.chapters
      .filter((c) => c.part === p.key)
      .map((c) => ({ slug: c.slug, title: c.title, summary: c.summary, audience: c.audience })),
  })).filter((p) => p.chapters.length);
}

function chapterPayload(c) {
  return {
    slug: c.slug,
    title: c.title,
    summary: c.summary,
    part: PARTS.find((p) => p.key === c.part).title,
    audience: c.audience,
    audienceLabel: AUDIENCES[c.audience],
    html: c.html,
    headings: c.headings,
    prev: c.prev,
    next: c.next,
  };
}

function snippetAround(text, terms, width = 160) {
  const folded = foldText(text);
  let pos = -1;
  for (const t of terms) {
    const p = folded.indexOf(t);
    if (p >= 0 && (pos < 0 || p < pos)) pos = p;
  }
  if (pos < 0) return text.slice(0, width) + (text.length > width ? " …" : "");
  const start = Math.max(0, pos - 50);
  const end = Math.min(text.length, start + width);
  return (start > 0 ? "… " : "") + text.slice(start, end).trim() + (end < text.length ? " …" : "");
}

// Alle Suchwörter müssen im Abschnitt (samt Kapitel- und Abschnittstitel) vorkommen.
// Treffer im Titel zählen mehr als im Text; je Kapitel höchstens drei Abschnitte.
function searchHandbook(hb, query, limit = 20) {
  const terms = foldText(query).split(/\s+/).filter((t) => t.length >= 2).slice(0, 8);
  if (!terms.length) return [];
  const hits = [];
  for (const c of hb.chapters) {
    const chapterTitle = foldText(c.title + " " + c.summary);
    let perChapter = 0;
    for (const s of c.sections) {
      const title = foldText(s.title);
      const hay = chapterTitle + " " + title + " " + foldText(s.text);
      if (!terms.every((t) => hay.includes(t))) continue;
      let score = 0;
      for (const t of terms) {
        if (title.includes(t)) score += 5;
        if (chapterTitle.includes(t)) score += 3;
        score += Math.min(foldText(s.text).split(t).length - 1, 5);
      }
      hits.push({
        slug: c.slug,
        chapter: c.title,
        section: s.id ? s.title : "",
        anchor: s.id,
        snippet: snippetAround(s.text || c.summary, terms),
        audience: c.audience,
        score,
      });
      perChapter++;
      if (perChapter >= 3) break;
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit).map(({ score, ...rest }) => rest);
}

module.exports = {
  PARTS,
  AUDIENCES,
  APP_SLUGS,
  slugify,
  foldText,
  parseFrontmatter,
  appUrl,
  loadHandbook,
  tableOfContents,
  chapterPayload,
  searchHandbook,
};
