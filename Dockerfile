# syntax=docker/dockerfile:1
# Production image for tohzawasho: Next.js standalone server on Node 24 (Debian slim, so the
# prebuilt sharp binaries used by next/image just work).

FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# NEXT_PUBLIC_* values are inlined at build time, so they are build arguments. NEXT_PUBLIC_APP_URL
# ends up inside every QR code URL: set it to the final public https URL before building.
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_STORAGE_BASE_URL
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_STORAGE_BASE_URL=$NEXT_PUBLIC_STORAGE_BASE_URL
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:24-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    STORAGE_DIR=/data/storage
# Uploaded photos live in STORAGE_DIR, which compose mounts from the host so a new image never
# touches them. The resized copies next/image makes are cached in .next/cache/images, which
# compose also mounts from the host so a new image does not have to resize every photo again.
RUN mkdir -p /data/storage /app/.next/cache/images && chown -R node:node /data /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
