FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache python3 gcc g++ openjdk17-jdk make docker-cli
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js cluster.js ./
COPY src ./src
ENV NODE_ENV=production
EXPOSE 5000
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5000/api/ready || exit 1
CMD ["node", "cluster.js"]
