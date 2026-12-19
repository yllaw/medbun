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
    '*/tsconfig.json' '*/packages/server/package.json' '*/packages/server/src'
COPY --from=upstream /usr/src/medplum/packages/server/package.json /tmp/release.json
WORKDIR /src/packages/server
RUN --network=none cmp package.json /tmp/release.json && \
    bun build src/index.ts src/otel/instrumentation.ts --root=src --outdir=dist \
    --target=bun --format=esm --packages=external --sourcemap=linked

FROM upstream
ARG MEDPLUM_COMMIT
LABEL org.opencontainers.image.revision=${MEDPLUM_COMMIT}
WORKDIR /usr/src/medplum
COPY --from=build /usr/local/bin/bun /usr/local/bin/bun
COPY --from=build /src/packages/server/dist/ ./packages/server/dist/
COPY preload.cjs ./medbun-preload.cjs
USER 1000
ENTRYPOINT ["bun", "--preload", "./packages/server/dist/otel/instrumentation.js", "--preload", "./medbun-preload.cjs", "packages/server/dist/index.js"]
