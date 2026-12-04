# Isolated execution image for candidate coding submissions (Node.js + Python 3, non-root).
FROM node:22-alpine
RUN apk add --no-cache python3
USER 65534:65534
WORKDIR /sandbox
