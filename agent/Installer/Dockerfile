# Baut das MSI-Paket. Eigenes Image statt apt-get bei jedem Lauf — Docker hält die Ebene im Cache,
# damit ein wiederholter Build nicht jedes Mal Pakete nachlädt.
FROM debian:12-slim

# wixl baut die MSI, msitools bringt msiinfo mit — damit lässt sich das Ergebnis anschließend
# prüfen (Tabellen auslesen), ohne es irgendwo installieren zu müssen.
RUN apt-get update \
 && apt-get install -y --no-install-recommends wixl msitools osslsigncode \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
ENTRYPOINT ["wixl"]
