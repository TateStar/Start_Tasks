FROM node:22-alpine AS runtime

# Instalar Nginx ligero sobre Alpine (soporte nativo linux/arm64 y linux/arm/v7)
RUN apk add --no-cache nginx wget tzdata \
    && mkdir -p /run/nginx /var/log/nginx /data /app/public

WORKDIR /app

# Copiar configuración de Nginx y servidor API de persistencia en disco
COPY nginx.conf /etc/nginx/http.d/default.conf
COPY server.js /app/server.js

# Copiar la aplicación frontend StartTasks
COPY index.html /app/public/index.html

# Permisos de ejecución para el proceso unificado de Nginx + API Node.js
RUN chmod +x /app/server.js \
    && chown -R node:node /app /data /run/nginx /var/log/nginx

ENV NODE_ENV=production
ENV PORT=8080
ENV API_PORT=3000
ENV DATA_DIR=/data
ENV STATE_FILE=/data/starttasks-state.json

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1

CMD ["node", "/app/server.js"]