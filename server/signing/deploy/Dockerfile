# The standalone Clikgate Signing Service as a container (Docker, Kubernetes, Google Cloud Run).
# Build from the repository root:   docker build -f server/signing/deploy/Dockerfile -t clikgate-signing server/signing
# The image has no shell and no package manager, runs as a non-root user, and needs no writable disk.
FROM node:22-alpine AS build
WORKDIR /build
COPY package.json package-lock.json tsconfig.json tsconfig.build.json tsconfig.cjs.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm ci --ignore-scripts && npm run build

FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY --from=build /build/dist/esm ./dist/esm
COPY --from=build /build/package.json ./package.json
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER nonroot
# Keys and settings come from the environment and a mounted file, never from the image:
#   CLIKGATE_SIGNING_KEY, CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY   secret keys or key vault references
#   CLIKGATE_SIGNING_RULES=/config/clikgate-signing.yaml
#   CLIKGATE_SIGNING_REQUEST_KEY   (Clikgate calls POST /sign)   or   CLIKGATE_API_KEY   (the service connects out)
CMD ["dist/esm/service/main.js"]
