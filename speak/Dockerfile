# Debian (glibc), not Alpine — Piper's official release binary is glibc-linked; musl
# compatibility (Alpine) would need a gcompat shim, and it's simpler/more reliable to just use a
# base that already matches what the upstream binary expects.
FROM node:24-slim
# Sicherheitsupdates des Unterbaus: das Basis-Image hinkt den Paketquellen oft Wochen hinterher.
# OS_REFRESH (Kalenderwoche, von stack_aktualisieren und images-auffrischen.sh gesetzt) erneuert die Schicht.
ARG OS_REFRESH=
RUN echo "Unterbau-Stand ${OS_REFRESH:-ohne Angabe}" && apt-get update && apt-get -y upgrade && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# python3/make/g++ are only a fallback for better-sqlite3's native module: npm normally pulls a
# prebuilt binary for linux-x64 glibc, these just make sure `npm ci` still succeeds if that ever
# fails to resolve.
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates ffmpeg python3 make g++ && rm -rf /var/lib/apt/lists/*

# Piper TTS engine — a real download at build time, not a runtime call: once these bytes are in
# the image, /opt/piper/piper does all inference locally with zero network access per request.
# Integrität (Audit D3): jeder Download ist auf eine SHA-256-Prüfsumme festgelegt, der Build bricht
# bei Abweichung ab. Piper-Release 2023.11.14-2 (Größe 26460462 Byte laut GitHub-API; GitHub
# veröffentlicht für dieses alte Asset keinen Digest, die Summe ist am 2026-12-02 beim Download
# ermittelt). Die Stimmen kommen aus einem festen Commit von rhasspy/piper-voices statt aus "main";
# ihre Summen sind die von Hugging Face veröffentlichten LFS-SHA-256 (.onnx) bzw. am 2026-12-02
# ermittelt und gegen die Git-Blob-Kennung des Commits geprüft (.onnx.json).
ARG PIPER_URL=https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz
ARG PIPER_SHA256=a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992
RUN curl -fsSL -o /tmp/piper.tar.gz "$PIPER_URL" \
    && echo "$PIPER_SHA256  /tmp/piper.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/piper.tar.gz -C /opt \
    && rm /tmp/piper.tar.gz \
    && chmod -R a+rX /opt/piper

# Voice models (also a one-time build-time fetch from the Piper voices repo, not a runtime
# dependency) — this app is now purpose-built for German phone announcements, so just the two
# voices the fallback path actually uses: Thorsten (male, "high" quality tier — an upgrade from
# the earlier "medium" tier) and Kerstin (female). English voices dropped; ElevenLabs is the
# primary engine now and Piper is only the offline/no-credits fallback for German prompts.
ARG VOICES_BASE=https://huggingface.co/rhasspy/piper-voices/resolve/670c4b326e8dfbdbbe6c14a9c5f56d4bb93dcd05/de/de_DE
RUN mkdir -p /opt/voices/de_DE-thorsten-high /opt/voices/de_DE-kerstin-low
RUN curl -fsSL -o /opt/voices/de_DE-thorsten-high/model.onnx "$VOICES_BASE/thorsten/high/de_DE-thorsten-high.onnx" \
    && curl -fsSL -o /opt/voices/de_DE-thorsten-high/model.onnx.json "$VOICES_BASE/thorsten/high/de_DE-thorsten-high.onnx.json" \
    && echo "9df1c43c61149ef9b39e618e2b861fbe41e1fcea9390b2dac62e8761573ea4f1  /opt/voices/de_DE-thorsten-high/model.onnx" | sha256sum -c - \
    && echo "6de734444e4c3f9e33b7ebe2746dbc19b71e85f613e79c65acf623200b99a76a  /opt/voices/de_DE-thorsten-high/model.onnx.json" | sha256sum -c -
RUN curl -fsSL -o /opt/voices/de_DE-kerstin-low/model.onnx "$VOICES_BASE/kerstin/low/de_DE-kerstin-low.onnx" \
    && curl -fsSL -o /opt/voices/de_DE-kerstin-low/model.onnx.json "$VOICES_BASE/kerstin/low/de_DE-kerstin-low.onnx.json" \
    && echo "d352a7641892cebf2903859af94e9ba81a141110215fe3943bcda7f7da401b7a  /opt/voices/de_DE-kerstin-low/model.onnx" | sha256sum -c - \
    && echo "56e708556b7b9b7a53c4f8957e021421e69f11a600962bba554cffbe72cf2d47  /opt/voices/de_DE-kerstin-low/model.onnx.json" | sha256sum -c -
RUN chmod -R a+rX /opt/voices

# Fail the build here (not at first user request) if the binary can't actually run on this platform.
RUN echo "Testlauf" | /opt/piper/piper --model /opt/voices/de_DE-thorsten-high/model.onnx --output_file /tmp/smoke.wav \
    && test -s /tmp/smoke.wav && rm /tmp/smoke.wav

# ffprobe (part of the ffmpeg package already installed above) verifies every generated file
# actually is WAV/mono/8kHz/16-bit (or 8-bit) before it's ever handed back to a user — the
# format guarantee isn't just "we told ffmpeg to do it", it's independently checked.

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Gemeinsame Server-Bibliotheken (packages/stack-core, Compose-Kontext „core“; scripts/ci.sh
# übergibt ihn mit --build-context). Nur die Bibliotheken selbst, keine Tests.
COPY --from=core package.json *.js /app/node_modules/@emha/stack-core/
# Alles außer dem, was .dockerignore ausschließt (Tests, Daten, Secrets, node_modules) —
# neue Dateien brauchen keine eigene COPY-Zeile mehr (Architektur-Review S3).
COPY . .
# Pre-create the library mount point owned by node — a named volume mounted here on first run
# inherits an empty directory's permissions from the image, so this avoids a root-owned volume
# the app can't write into.
RUN mkdir -p /data/library && chown -R node:node /data/library
# Cache-Busting (Architektur-Review S4): jedes ?v=__BUILD__ unter public/ wird zur Build-Kennung.
# BUILD_ID setzt stack_aktualisieren (scripts/install/lib.sh) auf den Git-Stand; ohne Angabe
# (Handbau, CI) nimmt der Build eine Prüfsumme über public/. Kein ?v= mehr von Hand hochzählen.
ARG BUILD_ID=
RUN id="${BUILD_ID:-$(find public -type f -exec sha256sum {} + | sort | sha256sum | cut -c1-12)}" \
 && case "$id" in ""|*[!A-Za-z0-9._-]*) echo "BUILD_ID ungültig: $id" >&2; exit 1 ;; esac \
 && grep -rlF "__BUILD__" public | xargs -r sed -i "s/__BUILD__/$id/g"
USER node
EXPOSE 3000
CMD ["node", "server.js"]
