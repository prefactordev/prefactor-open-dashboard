# Two stages: build the frontend with dev dependencies, then ship a runtime
# with NO node_modules at all — the server is zero-dependency Node, so the
# final image is just Node + this repo's files + the built dist/.
#
# Run it (the password is REQUIRED — the server refuses to expose itself
# beyond localhost without one, and in a container it must bind 0.0.0.0):
#
#   docker build -t prefactor-open-dashboard .
#   docker run -p 8788:8788 -v pfdash-data:/data \
#     -e DASHBOARD_PASSWORD=change-me \
#     -e PREFACTOR_API_TOKEN=eyJ... \
#     prefactor-open-dashboard
#
# The /data volume keeps the cache and saved token across restarts; without
# it every start re-backfills your whole history.

# Pinned by digest: a tag can be re-pointed at a different image, a digest can't.
# Dependabot updates both FROM lines.
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Installs the exact pnpm version named in package.json's "packageManager".
RUN npm install -g --ignore-scripts "$(node -p 'require("./package.json").packageManager')" \
  && pnpm install --frozen-lockfile
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN pnpm build

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/data \
    BIND_HOST=0.0.0.0 \
    PORT=8788
COPY package.json server.mjs ./
COPY server ./server
COPY --from=build /app/dist ./dist
VOLUME /data
EXPOSE 8788
# Drop root: the server only needs to read its files and write /data.
RUN mkdir -p /data && chown -R node:node /data /app
USER node
CMD ["node", "server.mjs"]
