# Debian (glibc), not Alpine — Piper's official release binary is glibc-linked; musl
# compatibility (Alpine) would need a gcompat shim, and it's simpler/more reliable to just use a
# base that already matches what the upstream binary expects.
FROM node:24-slim
WORKDIR /app

# python3/make/g++ are only a fallback for better-sqlite3's native module: npm normally pulls a
# prebuilt binary for linux-x64 glibc, these just make sure `npm ci` still succeeds if that ever
# fails to resolve.
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates ffmpeg python3 make g++ && rm -rf /var/lib/apt/lists/*

# Piper TTS engine — a real download at build time, not a runtime call: once these bytes are in
# the image, /opt/piper/piper does all inference locally with zero network access per request.
RUN curl -L -o /tmp/piper.tar.gz https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz \
    && tar -xzf /tmp/piper.tar.gz -C /opt \
    && rm /tmp/piper.tar.gz \
    && chmod -R a+rX /opt/piper

# Voice models (also a one-time build-time fetch from the Piper voices repo, not a runtime
# dependency) — this app is now purpose-built for German phone announcements, so just the two
# voices the fallback path actually uses: Thorsten (male, "high" quality tier — an upgrade from
# the earlier "medium" tier) and Kerstin (female). English voices dropped; ElevenLabs is the
# primary engine now and Piper is only the offline/no-credits fallback for German prompts.
RUN mkdir -p /opt/voices/de_DE-thorsten-high /opt/voices/de_DE-kerstin-low
RUN curl -L -o /opt/voices/de_DE-thorsten-high/model.onnx https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/thorsten/high/de_DE-thorsten-high.onnx \
    && curl -L -o /opt/voices/de_DE-thorsten-high/model.onnx.json https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/thorsten/high/de_DE-thorsten-high.onnx.json
RUN curl -L -o /opt/voices/de_DE-kerstin-low/model.onnx https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/kerstin/low/de_DE-kerstin-low.onnx \
    && curl -L -o /opt/voices/de_DE-kerstin-low/model.onnx.json https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/kerstin/low/de_DE-kerstin-low.onnx.json
RUN chmod -R a+rX /opt/voices

# Fail the build here (not at first user request) if the binary can't actually run on this platform.
RUN echo "Testlauf" | /opt/piper/piper --model /opt/voices/de_DE-thorsten-high/model.onnx --output_file /tmp/smoke.wav \
    && test -s /tmp/smoke.wav && rm /tmp/smoke.wav

# ffprobe (part of the ffmpeg package already installed above) verifies every generated file
# actually is WAV/mono/8kHz/16-bit (or 8-bit) before it's ever handed back to a user — the
# format guarantee isn't just "we told ffmpeg to do it", it's independently checked.

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js db.js library.js templates.js templates-data.js holidays.js presets.js pricing.js voices.js elevenlabs-voices.js synth.js seed-demo.js pronunciation-store.js music-beds.js ./
COPY lib ./lib
COPY public ./public
# Pre-create the library mount point owned by node — a named volume mounted here on first run
# inherits an empty directory's permissions from the image, so this avoids a root-owned volume
# the app can't write into.
RUN mkdir -p /data/library && chown -R node:node /data/library
USER node
EXPOSE 3000
CMD ["node", "server.js"]
