FROM oven/bun:1.4.4-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# The UI (TanStack Start, src/web): vite build writes its handler to dist/server and browser assets to dist/client.
FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json components.json vite.config.ts ./
COPY src ./src
RUN bun run build

# The updater (docs/updater.md), published as <version>-updater: the docker CLI with compose, and only its own
# code. It runs as root because it talks to the Docker socket.
FROM oven/bun:1.4.4-alpine AS updater
RUN apk add --no-cache docker-cli docker-cli-compose
WORKDIR /app
LABEL org.opencontainers.image.source="https://github.com/paulcedrick/openartifactd" \
      org.opencontainers.image.description="Installs openartifactd updates on a Docker Compose server" \
      org.opencontainers.image.licenses="Elastic-2.0"
COPY src/updater ./src/updater
ARG VERSION=
RUN if [ -n "$VERSION" ]; then echo "$VERSION" > VERSION; fi
ENV PORT=8788
EXPOSE 8788
CMD ["bun", "src/updater/main.ts"]

# The app: the default target.
FROM oven/bun:1.4.4-alpine AS app
WORKDIR /app
ENV NODE_ENV=production PORT=8787
LABEL org.opencontainers.image.source="https://github.com/paulcedrick/openartifactd" \
      org.opencontainers.image.description="Self-hosted artifact server for AI agents" \
      org.opencontainers.image.licenses="Elastic-2.0"
COPY --from=deps /app/node_modules ./node_modules
# Mermaid's single-file build, for diagrams in Markdown pages (src/markdown.ts). Only this file: the package's own
# dependencies would add tens of MB to the image.
COPY --from=build /app/node_modules/mermaid/dist/mermaid.min.js ./node_modules/mermaid/dist/mermaid.min.js
COPY package.json tsconfig.json ./
COPY src ./src
COPY --from=build /app/dist ./dist
# The release workflow passes the version (0.5.1, or edge-<sha> for main). /healthz and the account menu show it.
# Without it, a local build reports <package.json version>-dev.
ARG VERSION=
RUN if [ -n "$VERSION" ]; then echo "$VERSION" > VERSION; fi
# Uploaded files when STORAGE=fs; compose mounts a volume here.
RUN mkdir -p /app/data && chown bun:bun /app/data
USER bun
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8787/healthz >/dev/null || exit 1
CMD ["bun", "src/server.ts"]
