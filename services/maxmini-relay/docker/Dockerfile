FROM node:24-alpine

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.mjs ./

USER node
ENV MAXMINI_RELAY_HOST=0.0.0.0
ENV MAXMINI_RELAY_PORT=8787
ENV MAXMINI_RELAY_ROLE=primary

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "server.mjs"]
