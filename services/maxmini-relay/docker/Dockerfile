FROM node:24-alpine

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.mjs ./

USER node
ENV MAXMINI_RELAY_HOST=0.0.0.0
ENV MAXMINI_RELAY_PORT=18787
ENV MAXMINI_RELAY_ROLE=primary
ENV MAXMINI_RELAY_REQUIRE_TOKEN=1

EXPOSE 18787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:18787/healthz || exit 1
CMD ["node", "server.mjs"]
