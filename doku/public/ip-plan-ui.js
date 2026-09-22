// IP-Plan je Standort (Spec §6.1) — der dritte Abschnitt im Reiter „Netzwerk".
//
// Eigene Datei, weil der Plan nichts mit der Netzwerkübersicht darüber zu tun hat: er rechnet
// nichts selbst, sondern zeigt, was `GET /api/locations/:id/ip-plan` aus `lib/ip-plan.js`
// zurückgibt. app.js hängt ihn nur an seinen Platzhalter (`#ip-plan-mount`).
//
// Benutzt aus app.js: api, escapeHtml, loadingTextHtml. Aufgerufen wird hier nichts beim Laden.

// Hinweise am Eintrag: Wort UND Zeichen, nie nur Farbe (Hausregel 21/§7). Die Reihenfolge ist die
// Reihenfolge der Dringlichkeit — was eine Handlung verlangt (doppelt, außerhalb) steht vorn.
const IP_PLAN_FLAGS = {
  doppelt: { sign: "!", word: "doppelt", cls: "badge-danger", title: "Diese Adresse ist mehrfach vergeben." },
  ausserhalb: { sign: "↗", word: "außerhalb", cls: "badge-warn", title: "Diese Adresse liegt außerhalb des hinterlegten Netzes." },
  gateway: { sign: "", word: "Gateway", cls: "badge-info", title: "Als Gateway hinterlegt." },
  dns: { sign: "", word: "DNS", cls: "badge-info", title: "Als DNS-Server hinterlegt." },
  // Ohne Zusatzklasse: DHCP ist eine Einordnung, keine Bewertung — das neutrale `.badge` genügt.
  dhcp: { sign: "", word: "DHCP", cls: "", title: "Liegt im DHCP-Bereich — eine feste Adresse hier kann kollidieren." },
};

function ipPlanFlagsHtml(flags) {
  const list = Array.isArray(flags) ? flags : [];
  const known = Object.keys(IP_PLAN_FLAGS).filter((k) => list.includes(k));
  if (known.length === 0) return "";
  return known
    .map((key) => {
      const f = IP_PLAN_FLAGS[key];
      return `<span class="badge${f.cls ? ` ${f.cls}` : ""}" title="${escapeHtml(f.title)}">${
        f.sign ? `<span aria-hidden="true">${escapeHtml(f.sign)}</span> ` : ""
      }${escapeHtml(f.word)}</span>`;
    })
    .join(" ");
}

function ipPlanRangeText(r) {
  return r.from === r.to ? r.from : `${r.from} – ${r.to}`;
}

// Deep-Link auf den Gerätedatensatz. `&amp;` statt `&`, wie überall sonst im Markup dieser App —
// im Attribut ist ein nacktes `&` zwar meist verzeihlich, aber hier steht es direkt vor `open`,
// und die Schreibweise soll nicht von Fall zu Fall verschieden sein.
function ipPlanDeviceLinkHtml(customerId, device) {
  if (!device || (!device.id && !device.name)) return `<span class="muted">ohne Gerät</span>`;
  // Ein Gerät ohne Namen gibt es (Importe lassen den Namen zuweilen leer) — dann trägt die Zeile
  // die Kennung, damit sie überhaupt anklickbar ist.
  const name = (device.name || "").trim() || `Gerät ${device.id}`;
  if (!device.id || !customerId) return escapeHtml(name);
  const href = `#/kunden/${encodeURIComponent(customerId)}/it-doku?tab=general-devices&amp;open=${encodeURIComponent(device.id)}`;
  return `<a href="${href}">${escapeHtml(name)}</a>`;
}

// el: Zielelement (wird komplett ersetzt). locationId: Standort, dessen Plan gezeigt wird.
// Scheitert die Abfrage, bleibt ein Satz stehen — der Reiter darüber und die VLANs darunter
// sollen davon nichts merken.
// opts.fold (Übersicht-Runde 2026-09-22): der Plan steht in einem aufklappbaren Abschnitt des
// Netzwerk-Reiters, dessen Titel schon „IP-Plan" sagt — dann keine eigene Überschrift, dafür die
// Belegung als Kurzform im Titel (setNetzFoldCount aus app.js).
async function mountIpPlan(el, locationId, opts = {}) {
  if (!el) return;
  const head = opts.fold ? "" : `<h2 class="doku-subsection-title">IP-Plan</h2>`;
  const count = (text) => { if (opts.fold && typeof setNetzFoldCount === "function") setNetzFoldCount(opts.fold, text); };
  if (!opts.fold) el.classList.add("doku-subsection");
  el.innerHTML = `${head}${loadingTextHtml("Lädt IP-Plan...")}`;

  let data;
  try {
    data = await api(`/api/locations/${locationId}/ip-plan`);
  } catch (err) {
    el.innerHTML = `${head}
      <p class="muted">IP-Plan konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    return;
  }

  const plan = data.plan || {};

  // „Nicht berechenbar" ist ein eigener, benannter Zustand — kein leerer Abschnitt und keine
  // erfundene Null. Der Grund kommt vom Server (fehlender/ungültiger CIDR).
  if (!plan.ok) {
    count("nicht berechenbar");
    el.innerHTML = `${head}
      <p class="ip-plan-unavailable"><span class="status-warn"><span aria-hidden="true">!</span> nicht berechenbar</span>
        — ${escapeHtml(plan.reason || "Kein gültiges Netz hinterlegt.")}</p>
      <p class="muted doku-subsection-hint">Der IP-Bereich steht in der Netzwerkübersicht dieses Standorts (Feld „IP-Adressbereich", z.&nbsp;B. <code>10.30.0.0/24</code>).</p>`;
    return;
  }

  const freeRanges = (plan.ranges || []).filter((r) => r.kind === "frei");
  const dhcpRanges = (plan.ranges || []).filter((r) => r.kind === "dhcp");
  const entries = plan.entries || [];
  const invalid = plan.invalid || [];
  const customerId = data.location && data.location.customer_id;
  count(`${Number(plan.used) || 0} belegt, ${Number(plan.free) || 0} frei`);

  el.innerHTML = `
    ${head}
    <p class="ip-plan-summary">
      <span class="ip-plan-net">${escapeHtml(plan.network)}/${escapeHtml(String(plan.prefix))}</span>
      <span class="ip-plan-sep" aria-hidden="true">·</span>
      <span><strong>${Number(plan.used) || 0}</strong> belegt</span>
      <span class="ip-plan-sep" aria-hidden="true">·</span>
      <span><strong>${Number(plan.free) || 0}</strong> frei</span>
      <span class="ip-plan-sep" aria-hidden="true">·</span>
      <span>${Number(plan.hosts_total) || 0} möglich</span>
      <span class="ip-plan-sep" aria-hidden="true">·</span>
      ${
        dhcpRanges.length > 0
          ? `<span>DHCP-Bereich ab <code>${escapeHtml(dhcpRanges[0].from)}</code></span>`
          : `<span class="muted">kein freier DHCP-Bereich</span>`
      }
    </p>
    <p class="muted doku-subsection-hint">
      „frei" zählt nur Adressen außerhalb des DHCP-Bereichs — das sind die, die für ein festes Gerät noch zu vergeben sind.
      ${data.includesUnassignedDevices ? "Geräte ohne Standort zählen mit, weil dieser Kunde nur einen Standort hat." : ""}
    </p>

    <h3 class="ip-plan-h3">Freie Bereiche</h3>
    ${
      freeRanges.length === 0
        ? `<p class="muted">Keine freien Adressen außerhalb des DHCP-Bereichs.</p>`
        : `<ul class="ip-plan-ranges">${freeRanges
            .map((r) => `<li><code>${escapeHtml(ipPlanRangeText(r))}</code></li>`)
            .join("")}</ul>`
    }
    ${
      dhcpRanges.length === 0
        ? ""
        : `<p class="muted ip-plan-dhcp-note">Noch frei im DHCP-Bereich (nicht für feste Adressen vergeben):
             ${dhcpRanges.map((r) => `<code>${escapeHtml(ipPlanRangeText(r))}</code>`).join(", ")}</p>`
    }

    <!-- „Einträge", nicht „Vergebene Adressen": die Tabelle hat eine Zeile je gefundener Adresse,
         doppelte also zweimal und außerhalb liegende obendrein — die Zahl hier ist daher größer
         als das „belegt" in der Zusammenfassung, das nur verschiedene Adressen im Netz zählt. -->
    <h3 class="ip-plan-h3">Einträge <span class="muted">(${entries.length})</span></h3>
    ${
      entries.length === 0
        ? `<p class="muted">Noch keine Adresse vergeben.</p>`
        : `<div class="table-wrap"><table class="data-table ip-plan-table">
            <thead><tr><th>IP-Adresse</th><th>Gerät</th><th>Typ</th><th>Hinweis</th></tr></thead>
            <tbody>
              ${entries
                .map(
                  (e) => `<tr>
                    <td><code>${escapeHtml(e.ip)}</code></td>
                    <td>${ipPlanDeviceLinkHtml(customerId, e.device)}</td>
                    <td>${escapeHtml((e.device && e.device.geraetetyp) || "")}</td>
                    <td>${ipPlanFlagsHtml(e.flags) || `<span class="muted">–</span>`}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table></div>
          <p class="muted ip-plan-legende">Zeichen in der Spalte „Hinweis": <strong>!</strong> doppelt vergeben
            · <strong>↗</strong> außerhalb des Netzes · <strong>Gateway</strong>/<strong>DNS</strong> aus der
            Netzwerkübersicht · <strong>DHCP</strong> im DHCP-Bereich.</p>`
    }

    ${
      invalid.length === 0
        ? ""
        : `<h3 class="ip-plan-h3">Unlesbare Adressen <span class="muted">(${invalid.length})</span></h3>
           <p class="muted doku-subsection-hint">Diese Einträge sind keine IPv4-Adressen und fehlen deshalb im Plan.</p>
           <ul class="ip-plan-invalid">${invalid
             .map(
               (iv) => `<li>
                 <span class="status-warn"><span aria-hidden="true">!</span> unlesbar</span>
                 <code>${escapeHtml(iv.ip_adresse || "(leer)")}</code>
                 ${ipPlanDeviceLinkHtml(customerId, iv.device)}
               </li>`
             )
             .join("")}</ul>`
    }`;
}
