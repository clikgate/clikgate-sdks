# The Clikgate Signing Service as a container image, made from the same Linux programs as the release archives
# (go run ./internal/servicebuild writes them to dist/signing-service/image/linux-<arch>/). From server/go:
#   go run ./internal/servicebuild
#   docker buildx build --platform linux/amd64,linux/arm64 -f cmd/clikgate-signing-service/deploy/Dockerfile \
#     -t ghcr.io/clikgate/clikgate-signing-service:<version> dist/signing-service/image
# The image has no shell and no package manager, runs as a non-root user, needs no writable disk and opens no port.
# The base image is pinned by digest (gcr.io/distroless/static-debian12:nonroot, multi-arch index).
FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab
ARG TARGETARCH
COPY linux-${TARGETARCH}/clikgate-signing-service /clikgate-signing-service
USER nonroot
# Keys and rules come from the environment and a mounted file, never from the image:
#   CLIKGATE_API_KEY, CLIKGATE_SIGNING_KEY, CLIKGATE_SIGNING_TEST_KEY
#   CLIKGATE_SIGNING_RULES=/config/clikgate-signing.yaml
ENTRYPOINT ["/clikgate-signing-service"]
CMD ["run"]
