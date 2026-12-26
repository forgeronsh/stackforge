# A Stackforge server in a container: the `stackforge` binary and Bun, for the apps' code, on a
# base with the C library, the certificate authorities and nothing else (no shell). Built from a
# folder that holds the binary, not from the sources:
#
#   docker build -f self-host/Dockerfile -t stackforge dist/
#
# Bun has the version of `.prototools`.
FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS parts
RUN install -d -m 0700 /empty
COPY --chmod=0755 stackforge /stackforge

FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd
COPY --from=parts /usr/local/bin/bun /usr/local/bin/bun
COPY --from=parts /stackforge /usr/local/bin/stackforge
COPY --from=parts --chown=nonroot:nonroot /empty /etc/stackforge
COPY --from=parts --chown=nonroot:nonroot /empty /var/lib/stackforge
VOLUME ["/etc/stackforge", "/var/lib/stackforge"]
EXPOSE 25 80 443
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s CMD ["stackforge", "host", "status"]
# SIGTERM lets the requests in progress end.
STOPSIGNAL SIGTERM
ENTRYPOINT ["stackforge", "host"]
CMD ["start"]
