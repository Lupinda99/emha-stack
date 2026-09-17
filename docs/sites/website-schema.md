# Website-Produktionssystem für sites.emha.app

Verbindliches Playbook für jede neue Kundenwebsite. Ziel: modernes, animiertes, interaktives Ergebnis als reines statisches Bundle, DSGVO-konform, performant. Kein Server-Runtime auf `sites.emha.app` — Build lokal/CI, Output = Dateien.

## 1. Zielbild & Prinzipien

| Prinzip | Konkret |
|---|---|
| Static-first | Build erzeugt HTML/CSS/JS-Dateien, keine Server-Logik zur Laufzeit. Formulare/APIs laufen später ggf. als eigener Endpoint auf dem emha-Stack, nie auf `sites.emha.app`. |
| Performance-Budget | LCP < 2,0 s, CLS < 0,05, INP < 200 ms, Lighthouse ≥ 95 (Performance/A11y/Best Practices/SEO), JS-Bundle < 150 KB gzip pro Route. |
| Accessibility | WCAG 2.2 AA verbindlich, nicht optional. Tastaturbedienbarkeit, Fokus-Sichtbarkeit, Kontrast ≥ 4,5:1. |
| DSGVO-first | Impressum + Datenschutz Pflicht, TTDSG-Consent vor jedem nicht-essenziellen Cookie/Tracker, kein Google Fonts CDN (Fonts selbst hosten), kein CDN-Aufruf ohne SRI oder besser: kein CDN — alles gebündelt. |
| Progressive Enhancement | Seite funktioniert ohne JS (Inhalte lesbar, Links klickbar, Formulare senden). Animationen/3D sind Zusatz, nie Voraussetzung. `prefers-reduced-motion` wird immer respektiert. |

## 2. Tech-Stack

**Primärstack: Astro 5 (Islands) + Tailwind v4 + TypeScript, `output: "static"`.**
Begründung: Astro liefert per Default null JS, Islands laden Interaktivität nur dort, wo nötig (Alpine/Svelte/Preact-Komponenten) — passt zu Performance-Budget und Progressive Enhancement. Tailwind v4 (CSS-first, kein CDN, per Vite-Plugin gebaut) hält CSS klein und konsistent mit dem `tokens.css`-System der übrigen emha-Apps. TypeScript für Content-Collections-Typsicherheit (Leistungen, Referenzen als strukturierte Daten).

Alternativen (kurz):
- **11ty (Eleventy)** — noch minimalistischer, kein Insel-Modell, für sehr einfache Broschüren-Sites okay, aber schwächer bei interaktiven Komponenten.
- **Next.js (static export)** — überdimensioniert für reine Marketing-Sites, zieht React-Runtime auch wo nicht nötig, gegen Performance-Budget.
- **Reines Vite + Handwritten HTML** — volle Kontrolle, aber kein Content-Model, für Agentur-Fließbandproduktion zu langsam.

### 2.1 Bibliotheken nach Kategorie

**Motion/Animation**
| Lib | Version/Quelle | Einsatz |
|---|---|---|
| GSAP 3 (+ScrollTrigger, Flip, SplitText) | npm, jetzt kostenlos | Haupttool für Scroll-Animationen, Text-Reveals, komplexe Timelines |
| Motion (motion.dev) | npm | leichte UI-Mikroanimationen wo GSAP overkill wäre |
| Lenis | npm | Smooth Scroll, immer mit `prefers-reduced-motion`-Bypass |
| View Transitions API | nativ (Astro `<ViewTransitions />`) | Seitenübergänge ohne JS-Framework |
| Lottie (lottie-web / dotLottie) | npm | Vektor-Icon-Animationen (Header-Icons, Erfolgs-States) |
| Rive | npm/self-hosted `.riv` | interaktive State-Machine-Animationen (z. B. Maskottchen, Produktdemo) |

**3D & Mockups**
| Lib | Einsatz |
|---|---|
| Three.js / React Three Fiber (`@react-three/fiber` + `drei`) | nur als Island, für Hero-3D-Szenen |
| Spline (`@splinetool/viewer`) | schnelle 3D-Szenen ohne Custom-Shader-Code, Design-Team-freundlich |
| `<model-viewer>` | glTF-Produktmodelle, Drag-Rotate, AR-fähig |
| Device-Mockups | generiert via `imagegen-frontend-web`/Bildgen-Skills, als optimiertes AVIF eingebunden |
| WebGL-Shader | sparsam, nur Hero-Akzent, immer mit Poster-Fallback |
| Fallback-Pflicht | jede 3D/WebGL-Komponente: Poster-Bild bei `prefers-reduced-motion` oder WebGL-nicht-verfügbar |

**Interaktivität**
| Lib | Einsatz |
|---|---|
| Alpine.js | einfache UI-States (Menü, Akkordeon, Tabs) ohne Build-Overhead |
| Svelte/Preact Islands | komplexere interaktive Komponenten (Filter, Konfiguratoren) |
| Swiper 11 / Embla Carousel | Referenzen-/Testimonial-Slider |
| Barba.js | **nur wenn kein Astro View-Transitions genutzt wird** — Konflikt vermeiden, nicht beides |
| Fancybox / PhotoSwipe | Bildergalerien/Lightbox |
| Pagefind | statische Volltextsuche (für know-ähnliche Content-Seiten) |
| Leaflet / MapLibre | Karten self-hosted, kein Google-Maps-Embed ohne Consent |
| Formular-Backend | **offene Entscheidung**, siehe Abschnitt 6 |

**Bilder/Medien**
- Astro `<Image>`/Sharp-Pipeline, Output AVIF/WebP mit Fallback.
- `@unpic/astro` für responsive Bild-Sets.
- Video: self-hosted MP4/WebM mit Poster-Frame, kein Autoplay mit Ton.
- YouTube nur via `lite-youtube-embed` mit 2-Klick-Consent, nie direktes iframe.

**UI/Design**
- Tailwind v4, shadcn-Komponenten nur als Quellcode kopiert (kein Runtime-Package).
- Lucide Icons als Inline-SVG (kein Icon-Font, keine Emojis).
- Fontsource (self-hosted variable Fonts, kein Google Fonts CDN).
- Fluid Typography nach Utopia-Methode, Container Queries für Komponenten-Responsiveness.

**SEO/Structured Data**
- `astro-seo` + `@astrojs/sitemap`.
- Schema.org JSON-LD: LocalBusiness, Organization, FAQPage, BreadcrumbList.
- OpenGraph-Bilder zur Build-Zeit generiert (`astro-og-canvas` oder Satori).
- `robots.txt`, Canonical-Tags, `hreflang` nur bei Mehrsprachigkeit.

**Analytics (DSGVO)**
- Plausible oder Umami self-hosted (Empfehlung) — oder ganz ohne Analytics.
- GA4 nur mit explizitem Opt-in-Consent, sonst nicht laden.
- Google Search Console + Google Business Profile als Pflicht-Checkliste (site-google).
- Bing Webmaster Tools ergänzend.

**Consent**
- Klaro! oder Orestbida Cookieconsent v3, self-hosted, kein CDN-Script.

**Security**
- Statische Security-Header (CSP mit Build-generierten Nonces/Hashes, HSTS, Permissions-Policy, Referrer-Policy, COOP/CORP) — via Caddy-`header`-Direktive pro Site.
- SRI-Pflicht für jedes verbleibende CDN-Script (Ziel: möglichst kein CDN).
- `npm audit`/Dependabot bei jedem Build.
- Keine Inline-Event-Handler, Formulare mit Honeypot + Rate-Limit am Endpoint.

**Qualitäts-Tooling**
- Lighthouse CI (Budget-Gate im Build).
- axe-core / pa11y (automatisierte A11y-Checks).
- Playwright: visuelle Regression + A11y + Cross-Browser.
- `html-validate`, Linkchecker `lychee`, Bundle-Budget `size-limit`, `unlighthouse` für Full-Site-Scans.
- Schema Markup Validator, Google Rich Results Test.

**Nicht verwenden, weil:**
- Google Fonts CDN → DSGVO-Risiko (IP an Google), immer self-hosten.
- jQuery → unnötiger Overhead, Astro-Islands ersetzen jeden Anwendungsfall.
- Bootstrap/Bulma → generisches Look, widerspricht "modern & individuell"-Anspruch.
- WordPress/Elementor o. ä. → Server-Runtime, PHP, passt nicht zu statischem Hosting-Modell.
- Ungeprüfte CDN-Skripte ohne SRI → Supply-Chain-Risiko.
- Autoplay-Video mit Ton, Cookie-Banner mit Dark Patterns ("Alle akzeptieren" größer als "Ablehnen") → Rechtsrisiko.

## 3. Design-Workflow (6 Phasen)

| Phase | Aktivität | Skill(s) | Artefakt | Gate zur nächsten Phase |
|---|---|---|---|---|
| 1. Briefing | Kundendaten, Ziel, Zielgruppe, Wettbewerb erfassen | — | `briefing.md` (Struktur, Ton, Pflichtangaben) | Briefing vom Kunden/Owner freigegeben |
| 2. Brand/Moodboard | Farbwelt, Typografie, Logo-Richtung | `brandkit`, `design-taste-frontend`/`high-end-visual-design`/`gpt-taste`, ggf. `minimalist-ui`/`industrial-brutalist-ui` je nach Branche | Brand-Board, Farbtokens, Font-Wahl | Board optisch abgenommen (Owner oder Kunde) |
| 3. Section-Images | Pro Seitenabschnitt ein Referenzbild | `imagegen-frontend-web` | 1 Bild je Section (Hero, Leistungen, …) | Bildserie deckt alle Pflichtseiten-Sections ab |
| 4. Build | Astro-Komponenten aus Referenzbildern | `image-to-code`, `frontend-design` | lauffähiges Astro-Projekt, statisch buildbar | `npm run build` fehlerfrei, Struktur folgt Abschnitt 4 |
| 5. Motion/3D-Pass | Animationen, 3D-Mockups, Interaktions-Module ergänzen | site-motion-Agent, `dataviz` bei Diagrammen | fertige Interaktions-Layer inkl. reduced-motion-Fallbacks | jedes Modul hat funktionierenden No-JS/Reduced-Motion-Zustand |
| 6. QA/Launch | Security/A11y/Perf/SEO/Legal-Audit, Deploy | site-qa/-security/-a11y/-performance/-seo/-legal/-deploy-Agents | Launch-Report, live URL | Launch-Checkliste (Abschnitt 5) vollständig grün |

Bei Redesigns eines Bestandsauftritts zusätzlich `redesign-existing-projects` in Phase 1/2 für den Ist-Audit.

## 4. Pflicht-Seitenstruktur

Hero, Leistungen, Referenzen, Über uns, Kontakt, Impressum, Datenschutz, 404, Sitemap (`sitemap.xml` + sichtbare HTML-Sitemap optional), Favicon-Set/`site.webmanifest` (nach emha-Favicon-Standard, direkt nach `tokens.css` verlinkt).

### Interaktivitäts-Baukasten (Auswahlmenü, 10–15 Module)

| Modul | Lib | Perf-/A11y-Kosten | Reduced-Motion-Fallback |
|---|---|---|---|
| Scroll-pinned Story-Section | GSAP ScrollTrigger (pin) | mittel (Layout-Thrashing bei schlechter Impl.) | Pin deaktiviert, Sections normal scrollbar |
| 3D-Produktmockup mit Drag-Rotate | `<model-viewer>` oder R3F | hoch (WebGL-Bundle) | statisches Produktfoto (Poster) |
| Magnetische Buttons | Motion (motion.dev) | niedrig | Hover-Transform entfällt, normaler Hover-State |
| Text-Reveal (Scroll/SplitText) | GSAP SplitText + ScrollTrigger | niedrig–mittel | Text sofort vollständig sichtbar |
| Parallax-Layer | GSAP/CSS `transform` | mittel (CLS-Risiko) | Layer statisch, kein Transform |
| Animierte Stats-Counter | Motion + IntersectionObserver | niedrig | Endwert wird direkt gerendert |
| Vorher/Nachher-Slider | eigene Alpine-Komponente | niedrig | Slider als zwei nebeneinander stehende Bilder |
| Sticky Stacked Cards | GSAP ScrollTrigger + CSS `position: sticky` | mittel | Cards normal untereinander |
| Cursor-Follow Spotlight | CSS `--x/--y` + `mousemove`-Listener | niedrig, nur Desktop | kein Spotlight, normaler Hintergrund |
| Lottie-Icons | lottie-web/dotLottie | niedrig | statisches SVG-Icon |
| Animiertes SVG-Logo | Inline-SVG + CSS/GSAP | niedrig | statisches Logo |
| Interaktive Karte | MapLibre + Leaflet | mittel (Bundle), Consent nötig | statische Kartenabbildung + Adresslink |
| Testimonial-Marquee | CSS-Animation oder Embla | niedrig | horizontale Liste ohne Auto-Scroll |
| View-Transition Seitenwechsel | Astro `<ViewTransitions />` | niedrig | normaler Seitenwechsel |
| Vektor-3D-Hero (Spline) | `@splinetool/viewer` | hoch | Standbild/Video-Poster |

Jedes Modul: Einbau nur, wenn `prefers-reduced-motion: reduce` respektiert wird UND ein funktionsfähiger No-JS-Zustand existiert.

## 5. Agenten-Team

Reihenfolge (sequentiell, mit Handoffs): `site-lead` → `site-content` (parallel zu Designphase möglich) → `site-designer` → `site-builder` → `site-motion` → `site-seo` + `site-a11y` + `site-performance` + `site-security` (parallel, alle vor Launch) → `site-legal` (parallel ab Phase 1, Gate vor Launch) → `site-google` (nach erstem Deploy) → `site-qa` (Cross-Check vor Launch) → `site-deploy`.

| Agent | Verantwortung | Handoff an |
|---|---|---|
| site-lead | Briefing → Projektplan, koordiniert alle anderen Agents, entscheidet Gate-Übergänge | site-content, site-designer |
| site-content | deutsche Texte, Tonalität, Microcopy, Alt-Texte | site-designer/site-builder |
| site-designer | Brand/Moodboard/Section-Images via Design-Skills | site-builder |
| site-builder | Astro/Tailwind-Implementierung nach Referenzbildern | site-motion |
| site-motion | GSAP/3D/Interaktions-Pass inkl. reduced-motion | site-seo/-a11y/-performance/-security |
| site-seo | technisches + On-Page-SEO, Structured Data, Sitemaps | site-google |
| site-google | Search Console, Business Profile, Core Web Vitals, Rich Results, Indexierung | site-qa |
| site-security | Header/CSP/SRI/Dependency-Audit/Formular-Absicherung | site-qa |
| site-a11y | WCAG 2.2 AA Audit (axe/pa11y + manuell Tastatur) | site-qa |
| site-performance | Lighthouse CI, Budgets, Bild-/Font-Optimierung | site-qa |
| site-legal | Impressum/Datenschutz/Consent-Entwurf, markiert Anwaltsbedarf | site-lead (Freigabe-Gate) |
| site-qa | Playwright Cross-Browser/Visual/Link-Checks, hell+dunkel, mobil | site-deploy |
| site-deploy | Build → Deploy auf sites.emha.app, Live-Verifikation | site-lead (Abschluss) |

### Launch-Checkliste

- [ ] Lighthouse Performance/A11y/BestPractices/SEO je ≥ 95 (site-performance)
- [ ] LCP < 2,0 s, CLS < 0,05, INP < 200 ms auf Mobil gemessen (site-performance)
- [ ] axe-core/pa11y: 0 kritische/schwere Verstöße (site-a11y)
- [ ] Manuelle Tastaturnavigation komplette Seite möglich (site-a11y)
- [ ] CSP/HSTS/Permissions-Policy/Referrer-Policy live per `curl -I` geprüft (site-security)
- [ ] Kein CDN-Script ohne SRI, `npm audit` ohne High/Critical (site-security)
- [ ] Sitemap/robots.txt erreichbar, Structured Data validiert (Rich Results Test) (site-seo)
- [ ] Search Console + Business Profile eingerichtet/verifiziert (site-google)
- [ ] Impressum/Datenschutz/Consent-Banner funktionsfähig, Cookie-Banner ohne Dark Pattern (site-legal)
- [ ] Cross-Browser + hell/dunkel + mobil in Playwright geprüft (site-qa)
- [ ] Alle internen/externen Links funktionieren (lychee, 0 Broken Links) (site-qa)
- [ ] Seite funktioniert mit deaktiviertem JavaScript (Kerninhalte + Formular) (site-qa)
- [ ] Live-Login/Funktionstest im frischen Browser-Kontext durch Owner (site-deploy)

## 6. Offene Entscheidungen für den Owner

1. **Formular-Backend**: eigener kleiner Endpoint auf dem emha-Stack (z. B. `forms.emha.app`) vs. externer DSGVO-konformer Dienst. Muss vor erstem Kundenprojekt mit Kontaktformular entschieden werden.
2. **Analytics-Wahl**: Plausible/Umami self-hosted als Standard vorschlagen, oder grundsätzlich ganz darauf verzichten und nur Search Console als Datenquelle nutzen?
3. **Build-Pipeline-Ort**: Build lokal/CI (z. B. GitHub Actions) und Ergebnis per `scp` auf den VPS, oder Build direkt auf dem VPS ausführen? Erstere Variante hält den VPS schlank, erfordert aber CI-Setup pro Kundenrepo.
