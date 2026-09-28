# MeshCentral mit dem, was remote/emha-init.sh für das Branding braucht (2026-09-28): rsvg-convert
# macht aus shared/branding/logo.svg die PNG-Bilder, die MeshCentral für Kopf, PWA und Agent
# verlangt; Inter ersetzt IBM Plex Sans, das Alpine nicht als Paket führt (gleiche Anmutung, der
# Schriftzug im Logo bleibt lesbar). Version wie bisher fest, Updates bewusst von Hand.
FROM ghcr.io/ylianst/meshcentral:1.2.5
RUN apk add --no-cache rsvg-convert font-inter
