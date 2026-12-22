# Caddy with the two plugins the TalentFlow edge needs:
#   - caddy-dns/cloudflare: DNS-01 challenges, the only way to get a wildcard
#     certificate for *.talentflow.app (tenant subdomains);
#   - mholt/caddy-ratelimit: per-IP edge rate limits in front of the API's own
#     Redis-backed limiter.
# Using a different DNS provider? Swap the module (github.com/caddy-dns/<name>)
# and the `dns` line in the Caddyfile.
FROM caddy:2.10-builder AS builder
RUN xcaddy build \
    --with github.com/caddy-dns/cloudflare \
    --with github.com/mholt/caddy-ratelimit

FROM caddy:2.10
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
