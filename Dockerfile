ARG MEDBUN_REVISION=2
ARG BUN_IMAGE=oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8
ARG MEDPLUM_IMAGE=medplum/medplum-server:5.3.1@sha256:2aa70400d6d9ff7631539a3ac920ea24a764b9b1cf189ce0878c8d508b0b941e
ARG MEDPLUM_COMMIT=87a80a0c8fdbbb35d6d8c080f522f382e610203a
ARG MEDPLUM_SHA256=41daf332b8125942ba0d9e5af123cbfc8f7a26ab20f75a72d9248369a9834be9

FROM ${MEDPLUM_IMAGE} AS upstream
FROM ${BUN_IMAGE} AS build
ARG MEDPLUM_COMMIT
ARG MEDPLUM_SHA256
WORKDIR /src
ADD --checksum=sha256:${MEDPLUM_SHA256} https://codeload.github.com/medplum/medplum/tar.gz/${MEDPLUM_COMMIT} /tmp/medplum.tar.gz
RUN tar -xzf /tmp/medplum.tar.gz --strip-components=1 --wildcards \
    "medplum-${MEDPLUM_COMMIT}/LICENSE.txt" "medplum-${MEDPLUM_COMMIT}/NOTICE" \
    '*/tsconfig.json' '*/packages/server/package.json' '*/packages/server/src'
ADD --checksum=sha256:16f24303cf09bbea532339982d76693e126fc8baa86238279419fa86926eb1ff https://raw.githubusercontent.com/oven-sh/bun/bun-v1.5.0/LICENSE.md /src/bun-LICENSE.md
COPY --from=upstream /usr/src/medplum/packages/server/package.json /tmp/release.json
WORKDIR /src/packages/server
RUN --network=none cmp package.json /tmp/release.json && \
    bun build src/index.ts src/otel/instrumentation.ts --root=src --outdir=dist \
    --target=bun --format=esm --packages=external --sourcemap=linked

FROM ${BUN_IMAGE} AS runtime-files
RUN --network=none --mount=from=upstream,target=/upstream \
    cp -a /upstream/. /runtime && \
    rm /runtime/usr/bin/node && rm -rf /runtime/usr/src/medplum/packages/server/dist

# Resolve imports against the exact production dependency tree, including workspace links.
FROM ${BUN_IMAGE} AS bundle
WORKDIR /usr/src/medplum
COPY --from=runtime-files /runtime/usr/src/medplum/ ./
COPY --from=build /src/packages/server/dist/ ./packages/server/dist/
COPY bundle.ts brotli.ts ./
RUN --network=none bun build bundle.ts --compile --aot --no-compile-runtime \
    --aot-allow-code-from-disk --compile-inspector --outfile medbun.aot

FROM scratch
COPY --from=runtime-files /runtime/ /
ENV NODE_ENV=production
EXPOSE 5000 8103
ARG MEDBUN_REVISION
ARG MEDPLUM_COMMIT
ARG MEDPLUM_IMAGE
ARG BUN_IMAGE
LABEL org.opencontainers.image.source="https://github.com/yllaw/medbun" \
      org.opencontainers.image.revision=${MEDPLUM_COMMIT} \
      org.opencontainers.image.base.name=${MEDPLUM_IMAGE} \
      io.medbun.bun=${BUN_IMAGE} \
      io.medbun.revision=${MEDBUN_REVISION}
WORKDIR /usr/src/medplum
COPY LICENSE NOTICE ./licenses/medbun/
COPY third-party/medplum-NOTICE.txt ./licenses/medbun/third-party/
COPY --from=build /src/LICENSE.txt /src/NOTICE ./licenses/medplum/
COPY --from=build --chmod=644 /src/bun-LICENSE.md ./licenses/
COPY --from=build /usr/local/bin/bun /usr/local/bin/bun
COPY --from=build /src/packages/server/dist/otel/ ./packages/server/dist/otel/
COPY --from=bundle /usr/src/medplum/medbun.aot ./medbun.aot
COPY preload.ts ./medbun-preload.ts
USER 1000
ENTRYPOINT ["bun", "--aot-program-file", "./medbun.aot"]
