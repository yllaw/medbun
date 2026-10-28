ARG BUN_IMAGE=oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d
ARG MEDPLUM_IMAGE=medplum/medplum-server:5.2.9@sha256:ce687c9e73519c33413a0fabb12962966271e7ee1ee6d044ec4b9ad35522bdbf
FROM ${BUN_IMAGE} AS bun
FROM ${MEDPLUM_IMAGE}
# Both candidates use identical application files, native modules and OS libraries.
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /usr/src/medplum
USER 1000
