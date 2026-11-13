# MeshCentral mit dem, was remote/emha-init.sh für das Branding braucht (2026-09-28): rsvg-convert
# macht aus shared/branding/logo.svg die PNG-Bilder, die MeshCentral für Kopf, PWA und Agent
# verlangt; Inter ersetzt IBM Plex Sans, das Alpine nicht als Paket führt (gleiche Anmutung, der
# Schriftzug im Logo bleibt lesbar). Version fest, Updates bewusst von Hand. 1.3.1 seit 2026-11-13
# (Sicherheitsupdate): die nachgebildeten Stellen (decodeCookieAESGCM, adddeviceuser, Agent-Pfade,
# Konfigurationsschlüssel) sind gegen 1.2.5 unverändert, Durchstich mesh-control.live.test.js grün.
FROM ghcr.io/ylianst/meshcentral:1.3.1
RUN apk add --no-cache rsvg-convert font-inter
