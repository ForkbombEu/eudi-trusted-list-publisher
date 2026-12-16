FROM node:24-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY schemas ./schemas
COPY scripts/copy-xml-schemas.mjs ./scripts/

RUN npm run build && npm prune --omit=dev

FROM alpine:3.25 AS runtime

ENV NODE_ENV=production \
    TLP_HOST=0.0.0.0 \
    TLP_PORT=8080

WORKDIR /app

RUN addgroup -S -g 10001 publisher \
    && adduser -S -u 10001 -G publisher publisher \
    && apk add --no-cache libstdc++ openssl \
    && mkdir -p \
      /var/lib/eudi-trusted-list-publisher/publications \
      /var/lib/eudi-trusted-list-publisher/authoring \
      /var/lib/eudi-trusted-list-publisher/certificates \
    && chown -R publisher:publisher /app /var/lib/eudi-trusted-list-publisher

COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build --chown=publisher:publisher /app/package.json ./package.json
COPY --from=build --chown=publisher:publisher /app/node_modules ./node_modules
COPY --from=build --chown=publisher:publisher /app/dist ./dist
COPY --from=build --chown=publisher:publisher /app/src/web/assets ./src/web/assets

USER publisher

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e 'const port = process.env.TLP_PORT || "8080"; fetch("http://127.0.0.1:" + port + "/healthz").then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))'

CMD ["node", "dist/src/cli/main.js", "serve"]
