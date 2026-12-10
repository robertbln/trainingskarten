FROM node:24-alpine

WORKDIR /app

# Abhängigkeiten zuerst, damit Code-Änderungen den npm-Layer nicht verwerfen
COPY app/package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY app/ ./

# /data wird per Bind-Mount vom Host überlagert (siehe docker-compose.yml)
RUN mkdir -p /data && chown -R node:node /data

USER node

ENV NODE_ENV=production \
    PORT=8080 \
    DB_PATH=/data/app.db

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
