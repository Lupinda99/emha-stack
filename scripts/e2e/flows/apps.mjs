// Ablauf 3: jede App-Startseite antwortet ohne Konsolenfehler und ohne 5xx.
import { appSlugs, collectProblems } from "../lib/helpers.mjs";

export const flows = [
  {
    nr: 3,
    name: "App-Startseiten ohne Konsolenfehler",
    timeout: 300000,
    async run(t) {
      const slugs = appSlugs();
      const ctx = await t.context();
      const bad = [];
      for (const slug of slugs) {
        const page = await ctx.newPage();
        t.pages.push(page);
        const problems = collectProblems(page, t.cfg.domain);
        try {
          const url = slug === "dashboard" ? `https://${t.cfg.domain}/` : `${t.origin(slug)}/`;
          const res = await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
          if (res && res.status() >= 500) problems.push(`HTTP ${res.status()} Startseite`);
          if (new URL(page.url()).hostname.startsWith("auth.")) problems.push("landet bei der Anmeldung");
          else if ((await page.locator("h1").count()) === 0) problems.push("keine Überschrift (h1)");
        } catch (err) {
          problems.push(`lädt nicht: ${String(err.message).split("\n")[0].slice(0, 120)}`);
        }
        if (problems.length) {
          await t.saveShot(page, slug);
          bad.push(`${slug}: ${[...new Set(problems)].slice(0, 3).join("; ")}`);
        }
        await page.close();
      }
      if (bad.length) throw new Error(`${bad.length} von ${slugs.length} Apps mit Befund — ${bad.join(" | ")}`);
    },
  },
];
