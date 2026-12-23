# ADR-094 statement-reader pilot worker.
# The pilot target is the Muse VM under systemd (see README); this image is
# for reproducibility/local runs. It binds health on 127.0.0.1 only and needs
# outbound access to Supabase — it must never be published as an inbound API.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 8791
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8791/health || exit 1
CMD ["node", "dist/worker.js"]
