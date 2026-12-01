FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends android-tools-adb socat curl ca-certificates iproute2 \
 && rm -rf /var/lib/apt/lists/*
ARG TS_VERSION=1.80.3
RUN curl -fsSL https://pkgs.tailscale.com/stable/tailscale_${TS_VERSION}_amd64.tgz | tar xz -C /tmp \
 && cp /tmp/tailscale_${TS_VERSION}_amd64/tailscale /tmp/tailscale_${TS_VERSION}_amd64/tailscaled /usr/local/bin/ && rm -rf /tmp/tailscale_*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js registry.js meta.js entrypoint.sh ./
RUN chmod +x entrypoint.sh
ENV HOME=/data PORT=8080
CMD ["./entrypoint.sh"]
