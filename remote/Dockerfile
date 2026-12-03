# MeshCentral mit dem, was remote/emha-init.sh für das Branding braucht (2026-09-28): rsvg-convert
# macht aus shared/branding/logo.svg die PNG-Bilder, die MeshCentral für Kopf, PWA und Agent
# verlangt; Inter ersetzt IBM Plex Sans, das Alpine nicht als Paket führt (gleiche Anmutung, der
# Schriftzug im Logo bleibt lesbar). Version fest, Updates bewusst von Hand. 1.3.1 seit 2026-11-13
# (Sicherheitsupdate): die nachgebildeten Stellen (decodeCookieAESGCM, adddeviceuser, Agent-Pfade,
# Konfigurationsschlüssel) sind gegen 1.2.5 unverändert, Durchstich mesh-control.live.test.js grün.
FROM ghcr.io/ylianst/meshcentral:1.3.1
# Sicherheitsupdates des Unterbaus: das Basis-Image hinkt den Paketquellen oft Wochen hinterher.
# OS_REFRESH (Kalenderwoche, von stack_aktualisieren und images-auffrischen.sh gesetzt) erneuert die Schicht.
ARG OS_REFRESH=
RUN echo "Unterbau-Stand ${OS_REFRESH:-ohne Angabe}" && apk upgrade --no-cache
RUN apk add --no-cache rsvg-convert font-inter
