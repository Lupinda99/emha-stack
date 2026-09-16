// Dashboard: module search/filter + "zuletzt verwendet" (local-only, never sent anywhere — same
// per-viewer-convenience pattern as the theme toggle and every other app's "recent" list in this
// stack). Deliberately no fachliche Gruppierung: with 10 modules whose category isn't always
// obvious at a glance (is "go" networking or marketing tooling?), a wrong/arguable grouping would
// need its own explanation — the existing flat grid + this search stays clearer without it.
(function () {
  const RECENT_KEY = "emha_dashboard_recent";
  const MAX_RECENT = 5;

  function getRecent() {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    } catch {
      return [];
    }
  }
  function recordVisit(href) {
    try {
      const list = getRecent().filter((h) => h !== href);
      list.unshift(href);
      localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
    } catch {
      // localStorage unavailable (private mode etc.) — recent-modules is a convenience, fine to skip.
    }
  }

  const grid = document.querySelector(".module-grid");
  const modules = Array.from(grid.querySelectorAll(".module"));

  // Click handlers run before the browser follows the link, so recording here (rather than trying
  // to intercept/delay navigation) is reliable without any preventDefault gymnastics.
  modules.forEach((mod) => {
    mod.addEventListener("click", () => recordVisit(mod.getAttribute("href")));
  });

  function renderRecent() {
    const section = document.getElementById("recent-section");
    const list = document.getElementById("recent-list");
    const hrefs = getRecent().filter((href) => modules.some((m) => m.getAttribute("href") === href));
    if (hrefs.length === 0) {
      section.classList.add("hidden");
      return;
    }
    section.classList.remove("hidden");
    list.innerHTML = "";
    hrefs.forEach((href) => {
      const source = modules.find((m) => m.getAttribute("href") === href);
      const icon = source.querySelector(".icon");
      const name = source.querySelector(".name").textContent;
      const link = document.createElement("a");
      link.className = "recent-chip";
      link.href = href;
      link.appendChild(icon.cloneNode(true));
      const label = document.createElement("span");
      label.textContent = name;
      link.appendChild(label);
      link.addEventListener("click", () => recordVisit(href));
      list.appendChild(link);
    });
  }
  renderRecent();

  // Search/filter — matches module name or description, case-insensitive substring.
  const searchInput = document.getElementById("module-search");
  const searchStatus = document.getElementById("module-search-status");
  function applyFilter() {
    const q = searchInput.value.trim().toLowerCase();
    let visible = 0;
    modules.forEach((mod) => {
      const name = mod.querySelector(".name").textContent.toLowerCase();
      const desc = mod.querySelector(".desc").textContent.toLowerCase();
      const match = !q || name.includes(q) || desc.includes(q);
      // .hidden (tokens.css, !important) — not the native `hidden` attribute, which this page's
      // own `.module { display: flex }` rule (equal specificity, author stylesheet) can silently
      // override depending on source order.
      mod.classList.toggle("hidden", !match);
      if (match) visible++;
    });
    searchStatus.textContent = q ? `${visible} von ${modules.length} Modulen passend zu „${q}“` : "";
  }
  searchInput.addEventListener("input", applyFilter);

  // "/" focuses search from anywhere on the page, unless the user is already typing somewhere else.
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "/") return;
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) return;
    ev.preventDefault();
    searchInput.focus();
  });
})();
