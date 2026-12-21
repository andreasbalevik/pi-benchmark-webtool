# syntax=docker/dockerfile:1
# Pinned runtime: Node 24.24.0 LTS (Krypton) — see specs/003-docker-pi-execution/plan.md.
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm prune --omit=dev

FROM base
RUN apt-get update && apt-get install -y --no-install-recommends git python3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY scripts/corpus.py scripts/
COPY data/corpus-manifest.json data/
RUN python3 scripts/corpus.py setup data/corpus/leetcode-problems data/corpus-manifest.json \
    && rm -rf data/corpus/leetcode-problems/.git
# Pi CLI 1.10.0 runs each execution as a subprocess in a fresh workspace
# (host-pi-rpc mode recorded in every condition manifest).
RUN npm install -g @earendil-works/pi-coding-agent@1.10.0 && npm cache clean --force
COPY --from=build /app/node_modules ./node_modules
COPY src/*.mjs ./src/
COPY src/real-world ./src/real-world
COPY --from=build /app/public ./public
ENV BENCH_HOST=0.0.0.0 BENCH_PORT=4317 BENCH_DATA_DIR=/data/app \
    BENCH_EXTENSIONS_DIR=/data/extensions \
    BENCH_SKILLS_DIR=/data/skills
VOLUME ["/data"]
EXPOSE 4317
CMD ["node", "src/server.mjs"]
