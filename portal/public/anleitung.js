// Eine Anleitung (know-Eintrag, ?id=) oder ein Handbuch-Kundenkapitel (?kapitel=). Eintragstexte
// kommen von Mitarbeitern und gehen nur über textContent. Das Kapitel-HTML rendert know aus dem
// Repo (kein Nutzerinhalt) -- trotzdem wird es hier über eine enge Whitelist aufgebaut statt
// ungeprüft als innerHTML eingesetzt: nur bekannte Tags, nur href/id/class, Links nur https/#.
"use strict";
(function () {
  const C = window.portalCommon;
  const params = new URLSearchParams(location.search);
  const id = params.get("id") || "";
  const slug = params.get("kapitel") || "";

  const titleEl = document.getElementById("doc-title");
  const metaEl = document.getElementById("doc-meta");
  const docEl = document.getElementById("doc");
  const bodyEl = document.getElementById("doc-body");
  const actionsEl = document.getElementById("doc-actions");
  const attCard = document.getElementById("doc-attachments-card");
  const attEl = document.getElementById("doc-attachments");
  const errorEl = document.getElementById("doc-error");
  const errorText = document.getElementById("doc-error-text");

  function showError(message) {
    if (message) errorText.textContent = message;
    errorEl.hidden = false;
  }

  function sizeLabel(bytes) {
    if (!bytes) return "";
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;
  }

  async function loadEntry() {
    const r = await C.api("GET", `/api/anleitungen/${encodeURIComponent(id)}`);
    if (!r.ok) return showError(r.status === 404 ? null : r.data.error);
    const e = r.data;
    titleEl.textContent = e.title;
    document.title = `${e.title} -- Kundenportal`;
    metaEl.textContent = [e.category, e.updatedAt ? `Stand ${C.formatDate(e.updatedAt)}` : ""].filter(Boolean).join(" · ");
    actionsEl.appendChild(C.el("a", { className: "btn btn-primary", href: `/api/anleitungen/${encodeURIComponent(e.id)}/pdf` }, "Als PDF herunterladen"));
    if (e.context) bodyEl.appendChild(C.el("p", { className: "pre-wrap" }, e.context));
    if (e.steps && e.steps.length) {
      bodyEl.appendChild(C.el("h2", {}, "Schritte"));
      const ol = C.el("ol");
      for (const s of e.steps) ol.appendChild(C.el("li", { className: "pre-wrap" }, s));
      bodyEl.appendChild(ol);
    }
    for (const a of e.attachments || []) {
      attEl.appendChild(C.el("a", { className: "chip", href: `/api/anleitungen-anhang/${encodeURIComponent(a.id)}` }, `${a.name}${a.size ? ` (${sizeLabel(a.size)})` : ""}`));
    }
    attCard.hidden = !(e.attachments && e.attachments.length);
    docEl.hidden = false;
  }

  // --- Kapitel-HTML über Whitelist ------------------------------------------------------------------
  const ALLOWED = new Set(["P", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "STRONG", "EM", "B", "I", "CODE", "PRE", "BLOCKQUOTE", "A", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "BR", "HR", "DIV", "SPAN"]);
  const CLASS_OK = /^(callout|callout-(warn|danger|ok)|hb-table-wrap|data-table)$/;

  function safeHref(href) {
    const h = String(href || "");
    const kapitel = /^\/handbuch\/([a-z0-9-]+)(#[\w-]+)?$/.exec(h);
    if (kapitel) return { href: `/anleitung.html?kapitel=${kapitel[1]}${kapitel[2] || ""}`, external: false };
    if (/^#[\w-]+$/.test(h)) return { href: h, external: false };
    if (/^https:\/\//i.test(h)) return { href: h, external: true };
    return null;
  }

  function copySafe(src, dst) {
    for (const node of Array.from(src.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        dst.appendChild(document.createTextNode(node.textContent));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (!ALLOWED.has(node.tagName)) {
        copySafe(node, dst); // unbekanntes Element: nur sein Text/Inhalt bleibt
        continue;
      }
      const out = document.createElement(node.tagName.toLowerCase());
      if (/^H[3-6]$/.test(node.tagName) && /^[\w-]{1,80}$/.test(node.id || "")) out.id = node.id;
      const classes = String(node.getAttribute("class") || "").split(/\s+/).filter((c) => CLASS_OK.test(c));
      if (classes.length) out.className = classes.join(" ");
      if (node.tagName === "A") {
        const link = safeHref(node.getAttribute("href"));
        if (!link) {
          copySafe(node, dst);
          continue;
        }
        out.href = link.href;
        if (link.external) {
          out.target = "_blank";
          out.rel = "noopener noreferrer";
        }
      }
      copySafe(node, out);
      dst.appendChild(out);
    }
  }

  async function loadChapter() {
    const r = await C.api("GET", `/api/handbuch/${encodeURIComponent(slug)}`);
    if (!r.ok) return showError(r.status === 404 ? "Dieses Kapitel gibt es nicht (mehr) oder es ist nicht freigegeben." : r.data.error);
    const c = r.data;
    titleEl.textContent = c.title;
    document.title = `${c.title} -- Kundenportal`;
    metaEl.textContent = c.summary || "";
    const printBtn = C.el("button", { type: "button", className: "btn btn-ghost" }, "Drucken oder als PDF speichern");
    printBtn.addEventListener("click", () => window.print());
    actionsEl.appendChild(printBtn);
    const parsed = new DOMParser().parseFromString(String(c.html || ""), "text/html");
    copySafe(parsed.body, bodyEl);
    docEl.hidden = false;
    if (location.hash) {
      try {
        const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
        if (target) target.scrollIntoView();
      } catch {
        // kaputter Anker in der Adresse: einfach oben bleiben
      }
    }
  }

  C.requireMe().then((me) => {
    if (!me) return;
    if (id && /^\d+$/.test(id)) loadEntry();
    else if (slug && /^[a-z0-9-]+$/.test(slug)) loadChapter();
    else showError();
  });
})();
