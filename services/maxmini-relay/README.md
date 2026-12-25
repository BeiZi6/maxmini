# services/maxmini-relay

Zero-knowledge E2E relay for Maxmini supporting two deployment targets:

1. **Self-hosted Docker (`docker/`)**: Binds strictly to `127.0.0.1:18787` so it never conflicts with existing `:80`/`:443` Caddy or proxy containers. See `docker/Caddyfile.snippet` for the reverse-proxy block (newline-separated `transport http` directives, zero semicolons, in-place write + `caddy validate`).
2. **Cloudflare Workers (`cloudflare/`)**: Hot-standby relay backed by SQLite Durable Objects and WebSocket Hibernation.

No E2E keys or decrypted payloads ever reach the relay server.
