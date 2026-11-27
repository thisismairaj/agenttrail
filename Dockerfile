# agenttrail collector. Build: docker build -t agenttrail-collector .   Run: see docs/deploy.md
# Stage 1 compiles the TypeScript collector (and the SDK's redaction code it imports) into one ES module.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sdk/package.json packages/sdk/
COPY apps/collector/package.json apps/collector/
RUN npm ci --ignore-scripts
COPY packages/sdk/src packages/sdk/src
COPY apps/collector/src apps/collector/src
# pg and PGlite stay external: PGlite loads its WASM files from its own package folder.
# esbuild comes with tsx; --no-install fails the build instead of downloading an unpinned copy.
RUN npx --no-install esbuild apps/collector/src/server.ts --bundle --platform=node --format=esm --target=node24 \
      --external:pg --external:pg-native --external:@electric-sql/pglite \
      --outfile=dist/server.mjs \
 && npx --no-install esbuild apps/collector/src/admin.ts --bundle --platform=node --format=esm --target=node24 \
      --external:pg --external:pg-native --external:@electric-sql/pglite \
      --outfile=dist/admin.mjs \
 && cp apps/collector/src/schema.sql dist/

# Stage 2 has production dependencies only and runs as the unprivileged "node" user.
FROM node:24-slim
ENV NODE_ENV=production PORT=8787 PGLITE_DIR=/data/pgdata
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sdk/package.json packages/sdk/
COPY apps/collector/package.json apps/collector/
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
 && mkdir -p /data && chown node:node /data
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server.mjs"]
