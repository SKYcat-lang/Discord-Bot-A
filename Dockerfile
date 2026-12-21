FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./

RUN npm ci --omit=dev \
    && (node --input-type=module -e "import Database from 'better-sqlite3'; new Database(':memory:').close();" \
        || (cd node_modules/better-sqlite3 && node ../prebuild-install/bin.js \
            && node --input-type=module -e "import Database from 'better-sqlite3'; new Database(':memory:').close();")) \
    && npm cache clean --force

COPY index.js api.js config.js database.js Config.example.json ./
COPY commands ./commands
COPY services ./services
COPY security ./security

RUN mkdir -p /app/data /app/certs \
    && chown -R node:node /app

ENV NODE_ENV=production \
    DB_PATH=/app/data/database.sqlite \
    ADMIN_CERTS_DIR=/app/certs \
    ADMIN_HOST=0.0.0.0 \
    ADMIN_PORT=3000

USER node

EXPOSE 3000

CMD ["node", "index.js"]
