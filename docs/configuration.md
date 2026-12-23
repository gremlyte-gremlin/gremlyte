# Configuration

A basic install needs none of this. Start with the [quickstart](../README.md#quickstart-docker-compose).

## Beyond localhost

Put a TLS reverse proxy in front for anything beyond a network you trust, and set `DASH_COOKIE_SECURE=true` and `DASH_ALLOWED_HOSTS`. Docker-published ports bypass host firewalls such as ufw: keep `GREMLYTE_BIND=127.0.0.1` when the proxy runs on the same host, otherwise bind to the one interface the proxy uses (or put the proxy on the compose network and publish nothing). See Docker's [packet filtering and firewalls](https://docs.docker.com/engine/network/packet-filtering-firewalls/) docs.

Create agent keys while browsing Gremlyte at the address your agents will use: the setup prompt uses that address.

## Other ways to run it

- **Build from source:** add `--build` to `docker compose up -d`.
- **Without Docker:** `npm ci && cp .env.example .env.local && npm run dev`. It needs a Redis; set `REDIS_*`.

## Upgrading an old install

Installs with `DASH_ADMIN_PASSWORD_HASH` import the hash as user `admin` if there are no users. `DASH_SESSION_SECRET` is ignored.

Already-saved connector kinds that were removed are skipped with a server-log notice, whether in YAML or SQLite. SQLite rows are left untouched; an unrecognized kind is still a configuration error. To reconnect an agent, create a key in **Settings → Agents**.

Skipped SQLite rows keep their encrypted credentials. If you no longer need them, revoke the credentials where they were issued, then stop Gremlyte, back up the database and run `DELETE FROM connectors WHERE kind IN ('openclaw', 'paperclip', 'redis-alerts');`.

## Operator-managed YAML sources

Most installs create keys in **Settings → Agents**. Operator-managed `ingest` sources can still be configured in YAML and appear read-only in Settings. Copy `gremlyte.config.example.yaml` to `gremlyte.config.yaml` and mount it read-only (compose shows how). Set the path with `GREMLYTE_CONFIG` (`MC_CONFIG` still works). Secrets are `${ENV_VAR}` references; an unset variable for an active connector is a configuration error that names it. `GREMLYTE_INFRA` checks are additive; a YAML check with the same name takes precedence.

The design is in [connectors.md](connectors.md). The plan-limits reporter adapters are based on [pi-plan-limits](https://github.com/bishalr0y/pi-plan-limits) by Bishal Roy ([MIT](../reporter/LICENSE-pi-plan-limits)).

## All environment variables

Add any of these to `.env` (or `.env.local` for `npm run dev`).

```bash
# --- Auth (create your admin account on first open; no auth env required) ---
# Existing installs only: optionally import a legacy scrypt hash as user admin.
DASH_ADMIN_PASSWORD_HASH=
# Set to true when served over HTTPS, e.g. behind a single reverse proxy such as Nginx Proxy Manager.
DASH_COOKIE_SECURE=false
# Set to 1 behind exactly one reverse proxy such as Nginx Proxy Manager (trusts its X-Forwarded-For for rate limiting);
# only the proxy must be able to reach the app port (see GREMLYTE_BIND below). Leave empty when exposed directly.
DASH_TRUSTED_PROXY=
# Comma list of allowed Host headers, e.g. gremlyte.example.com (empty = no restriction)
DASH_ALLOWED_HOSTS=
# Legacy ingest token: accepts agents, activity and approvals, and works with POST /api/activity.
# Prefer keys from Settings → Agents.
DASH_INGEST_TOKEN=

# --- Redis ---
# Docker Compose ignores these: it runs its own Redis with a generated password on an internal network.
# Set them only for `npm run dev` or an external Redis. REDIS_PASSWORD_FILE is an alternative to REDIS_PASSWORD.
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=

# --- Storage ---
# Directory for the SQLite database (the compose file mounts a volume at /data)
SQLITE_DATA_DIR=./data
# Optional 32 random bytes (unpadded base64url); otherwise generated in SQLITE_DATA_DIR/secret.key on first use.
GREMLYTE_SECRET_KEY=
# Full path override for the database file (default: <SQLITE_DATA_DIR>/gremlyte.db)
SQLITE_PATH=

# --- Connector config file (optional) ---
# Default: ./gremlyte.config.yaml.
# MC_CONFIG is the older name and still works as a fallback.
GREMLYTE_CONFIG=
MC_CONFIG=

# Ollama: shown on the Infra page when set
OLLAMA_BASE_URL=
# Extra Infra-page services, Name=url pairs (up = answers below 400 within 5s), e.g.
# GREMLYTE_INFRA=Publisher=https://publisher.example/health,NAS=http://nas.lan:5000
GREMLYTE_INFRA=

# --- TLS ---
# Trust a self-signed certificate (never disable TLS checks globally):
# NODE_EXTRA_CA_CERTS=/path/to/gateway-ca.pem

# --- Misc ---
# Stamped by the Dockerfile build arg; shown by /api/version
# BUILD_TIME=
# Host port for docker compose, published on GREMLYTE_BIND only. Docker-published ports bypass ufw/firewalld, so prefer
# 127.0.0.1 (proxy on this host) or the single interface your proxy uses over 0.0.0.0.
GREMLYTE_PORT=3000
GREMLYTE_BIND=127.0.0.1
```
