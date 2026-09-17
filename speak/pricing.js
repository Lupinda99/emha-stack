// Grobe Kostenschätzung je Anbieter, aus den öffentlichen Listenpreisen (Stand 09/2026).
// Bewusst als Schätzung markiert: der tatsächliche Preis hängt vom gebuchten Tarif/Freikontingent
// ab (Azure F0: 500.000 Zeichen/Monat kostenlos; ElevenLabs-Abos bündeln Zeichen-Guthaben).
const PRICING = {
  asOf: "2026-09",
  disclaimer: "Schätzung auf Basis der Listenpreise der Anbieter, ohne Gewähr — der tatsächliche Preis hängt vom gebuchten Tarif ab.",
  engines: {
    azure: {
      perThousandChars: 0.016,
      currency: "USD",
      note: "Azure Neural TTS: ca. $16 je 1 Mio. Zeichen, 500.000 Zeichen/Monat im F0-Freikontingent enthalten.",
    },
    elevenlabs: {
      perThousandChars: 0.1,
      currency: "USD",
      note: "ElevenLabs (Standard-Stimme, Modell Multilingual v2): ca. $0,10 je 1.000 Zeichen, abhängig vom gebuchten Zeichen-Kontingent. Das günstigere Modell „Flash v2.5\" kostet die Hälfte des Zeichen-Guthabens.",
    },
    piper: {
      perThousandChars: 0,
      currency: null,
      note: "Läuft lokal auf dem Server — kostenlos, kein Internetzugriff nötig.",
    },
  },
};

function estimateCost(engine, charCount) {
  const e = PRICING.engines[engine] || PRICING.engines.piper;
  const chars = Number.isFinite(charCount) && charCount > 0 ? charCount : 0;
  const cost = (chars / 1000) * e.perThousandChars;
  return { engine, charCount: chars, cost, currency: e.currency, note: e.note };
}

module.exports = { PRICING, estimateCost };
