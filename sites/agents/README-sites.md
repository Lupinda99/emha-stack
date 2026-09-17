# sites.emha.app — Agenten-Team für Website-Produktion

Fixes Team für jede neue Kundenwebsite auf `sites.emha.app` (statisches Hosting, Astro 5 + Tailwind v4 + TypeScript). Details/Begründung: `website-schema.md`.

## Agenten

| Agent | Rolle | Model |
|---|---|---|
| `site-lead` | Orchestrator: Briefing → Projektplan, Gate-Verwaltung | opus |
| `site-content` | Deutsche Texte, Microcopy, Alt-Texte | sonnet |
| `site-designer` | Brand/Moodboard/Section-Referenzbilder (Design-Skills) | sonnet |
| `site-builder` | Astro/Tailwind-Implementierung nach Referenzbildern | sonnet |
| `site-motion` | GSAP/3D/Interaktions-Pass inkl. reduced-motion | sonnet |
| `site-seo` | Technisches + On-Page-SEO, Structured Data, Sitemaps | sonnet |
| `site-google` | Search Console, Business Profile, Core Web Vitals, Rich Results | sonnet |
| `site-security` | Header/CSP/SRI/Dependency-Audit/Formular-Absicherung | sonnet |
| `site-a11y` | WCAG 2.2 AA Audit (axe/pa11y + manuelle Tastaturprüfung) | sonnet |
| `site-performance` | Lighthouse CI, Budgets, Bild-/Font-Optimierung | sonnet |
| `site-legal` | Impressum/Datenschutz/Consent-Entwurf, Anwaltshinweise | sonnet |
| `site-qa` | Playwright Cross-Browser/Visual/Link-Checks, hell+dunkel, mobil | sonnet |
| `site-deploy` | Build → Deploy auf sites.emha.app, Live-Verifikation | sonnet |

## Ablaufreihenfolge

1. `site-lead` — Briefing + Projektplan.
2. `site-content` (kann parallel zu 3. starten).
3. `site-designer` — Brand/Moodboard/Section-Images.
4. `site-builder` — Implementierung.
5. `site-motion` — Motion/3D/Interaktions-Pass.
6. Parallel: `site-seo`, `site-security`, `site-a11y`, `site-performance`.
   `site-legal` läuft bereits ab Schritt 1 parallel mit, ist aber Gate vor Launch.
7. `site-qa` — finaler Cross-Check, erteilt Deploy-Freigabe.
8. `site-deploy` — Build, Deploy, Live-Verifikation.
9. `site-google` — **nur auf ausdrücklichen Wunsch** (Standard seit 2026-09-17: Präsentations-Sites für Kunden, keine Google-Einrichtung). Wenn gewünscht: nach erstem Deploy Search-Console-/Business-Profile-Checkliste, Indexierungsstatus.

Kein Agent überspringt sein Gate ohne Beleg der vorherigen Phase — siehe `plan.md`/`launch-checklist.md`, die `site-lead` pro Projekt führt.
