# syntax=docker/dockerfile:1
# Pinned runtime: Node 24.24.0 LTS (Krypton) — see specs/003-docker-pi-execution/plan.md.
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm prune --omit=dev && npm dedupe

FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
WORKDIR /app
# Pi CLI 1.10.0 runs each execution as a subprocess in a fresh workspace
# (host-pi-rpc mode recorded in every condition manifest).
RUN npm install -g @earendil-works/pi-coding-agent@1.10.0 && npm cache clean --force
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/src ./src
COPY --from=build /app/public ./public
COPY --from=build /app/astryx-themes.js ./astryx-themes.js
COPY --from=build /app/index.html ./index.html
ENV BENCH_HOST=0.0.0.0 BENCH_PORT=4317 BENCH_DATA_DIR=/data/app \
    BENCH_CORPUS_DIR=/data/corpus/leetcode-problems \
    BENCH_MANIFEST=/data/corpus-manifest.json \
    BENCH_EXTENSIONS_DIR=/data/extensions \
    BENCH_SKILLS_DIR=/data/skills
VOLUME ["/data"]
EXPOSE 4317
CMD ["node", "src/server.mjs"]
