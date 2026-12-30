# Build from repository root: docker buildx build -f image/Dockerfile .
# Parent index contains blog Dockerfile.pi's exact amd64 manifest plus arm64.
FROM node:22.19.0-slim@sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90

LABEL org.opencontainers.image.source="https://github.com/JamesMillerBlog/agent-tools"

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates git openssh-server iptables unzip gh=2.23.0+dfsg1-1 \
  && mkdir -p /usr/local/lib/gh \
  && mv /usr/bin/gh /usr/local/lib/gh/gh \
  && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_*

RUN npm install -g --ignore-scripts pnpm@10.33.2 @earendil-works/pi-coding-agent@0.78.0 \
  && npm cache clean --force

# Pinned, checksum-verified gitleaks for `sdlc privacy` (fail closed if absent).
COPY image/install-gitleaks.mjs /tmp/install-gitleaks.mjs
RUN node /tmp/install-gitleaks.mjs /usr/local/bin && rm /tmp/install-gitleaks.mjs

# Copy only runtime sources. Never copy host config, credentials or working tree.
WORKDIR /opt/agent-tools
COPY package.json package-lock.json image.lock ./
COPY bin/ ./bin/
COPY src/ ./src/

# Pinned, checksum-verified Antigravity CLI (agy 1.6.4) + fail-closed tmpfs wrapper.
COPY image/install-antigravity.mjs /tmp/install-antigravity.mjs
RUN node /tmp/install-antigravity.mjs && rm -f /tmp/install-antigravity.mjs
COPY templates/ ./templates/
COPY rules/ ./rules/
RUN npm link --ignore-scripts --omit=dev \
  && npm ci --ignore-scripts \
  && npm cache clean --force
# Trusted replay uses these lockfile-pinned test tools offline; no PR npm install.
ENV PATH="/opt/agent-tools/node_modules/.bin:${PATH}"

COPY --chmod=755 image/gh-shim /usr/local/bin/gh
COPY image/egress-allow /etc/sdlc/egress-allow
COPY image/egress-allow-antigravity /etc/sdlc/egress-allow-antigravity
COPY --chmod=755 recipes/mac-docker/entrypoint.sh /usr/local/bin/sdlc-entrypoint
RUN useradd --create-home --shell /bin/bash agent \
  && passwd -d agent \
  && mkdir -p /work /run/sshd /home/agent/.ssh /home/agent/.pi/agent/skills/sdlc-build \
  && chmod 700 /home/agent/.ssh \
  && chown -R agent:agent /work /home/agent \
  && printf '%s\n' \
    'Port 22' \
    'HostKey /etc/ssh/ssh_host_ed25519_key' \
    'PermitRootLogin no' \
    'PasswordAuthentication no' \
    'PermitEmptyPasswords no' \
    'KbdInteractiveAuthentication no' \
    'PubkeyAuthentication yes' \
    'AuthenticationMethods publickey' \
    'AllowUsers agent' \
    'AllowAgentForwarding no' \
    'AllowTcpForwarding no' \
    'X11Forwarding no' \
    'PermitTunnel no' \
    'UsePAM no' \
    'Subsystem sftp internal-sftp' > /etc/ssh/sshd_config

COPY --chown=agent:agent skills/worker/sdlc-build/SKILL.md /home/agent/.pi/agent/skills/sdlc-build/SKILL.md

# Root is needed only for sshd; SSH sessions always run as agent.
# CI container jobs need root to manage the runner-provided workspace.
WORKDIR /work
EXPOSE 22
ENTRYPOINT ["/usr/local/bin/sdlc-entrypoint"]
CMD ["sshd"]
