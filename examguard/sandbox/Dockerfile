# Isolated execution image for candidate coding submissions (Node.js, Python 3, C/C++, Java 17, non-root).
FROM node:22-alpine
RUN apk add --no-cache python3 gcc g++ musl-dev openjdk17-jdk
USER 65534:65534
WORKDIR /sandbox
