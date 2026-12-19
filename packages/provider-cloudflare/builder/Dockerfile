# The builder of Forgeron Cloud: one container per build, started without Internet access.
# Build context: a folder holding this file, main.ts, steps.ts, contracts.sha256 and `stackforge` (the CLI built
# for linux/amd64 by the release workflow). Images are pinned by digest when published.
FROM oven/bun:1.4.4-debian
RUN useradd --uid 10001 --home-dir /work --create-home builder
COPY stackforge /usr/local/bin/stackforge
COPY main.ts steps.ts contracts.sha256 /opt/builder/
# Cloudflare Containers' kernel has no Landlock: the VM, used once, is the sandbox (steps.ts).
ENV STACKFORGE_CONFINEMENT=vm
USER builder
WORKDIR /work
EXPOSE 8080
ENTRYPOINT ["bun", "/opt/builder/main.ts"]
