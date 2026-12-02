// Assistent: Vorschlag „Neustart / Dienst neu starten“ (prepare_reboot) fertig machen (Audit K16).
// Nur ein Agent des Kunden im Blick ist erlaubt, und die Bestätigungskarte nennt das Ziel aus der
// Datenbank — nie den Modelltext. Sonst könnte ein Geräte- oder Rackname im Kontext das Modell
// Gerät A beschreiben lassen, während der Befehl an B geht. Die Antwort wird frisch und nur aus
// geprüften Feldern gebaut (keine `affected`/`objects`/`kind` aus der Modellantwort).
"use strict";

const REFUSAL = "Einen Neustart schlägt der Assistent nur für ein Gerät des Kunden im Blick vor. Bitte die Kunden- oder Geräteseite öffnen und dort fragen.";

// params: Ergebnis des prepare_reboot-Validators ({ agent_id, type, params }).
async function rebootProposal(pool, { scopeCustomerId, params, api, risk }) {
  const target = Number.isInteger(scopeCustomerId) ? (await pool.query(
    `SELECT a.hostname, c.name AS customer_name FROM rmm_agents a
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
      WHERE a.id = $1 AND a.customer_id = $2`, [params.agent_id, scopeCustomerId])).rows[0] : null;
  if (!target) return { understood: false, message: REFUSAL };
  const label = `${target.hostname} (${target.customer_name})`;
  return {
    understood: true,
    action: "prepare_reboot",
    params,
    api,
    risk,
    description: params.type === "REBOOT"
      ? `Gerät „${label}“ neu starten.`
      : `Dienst „${params.params.service}“ auf „${label}“ neu starten.`,
    affected: [{ type: "Gerät", label }],
  };
}

module.exports = { rebootProposal, REFUSAL };
