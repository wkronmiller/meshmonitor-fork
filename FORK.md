# Fork notes (rory.technology platform)

This repository is a fork of [Yeraze/meshmonitor](https://github.com/Yeraze/meshmonitor).
It exists for one reason: this deployment is reachable only from a Tailscale
tailnet, so it should not also require a MeshMonitor account.

Everything else — features, schema, migrations, upstream fixes — is upstream.
Keep the diff to upstream as small as that goal allows.

## Branch layout

- `main` tracks upstream.
- `platform` is the branch we build and deploy. It is based on an upstream
  release tag (currently `v4.18.3`) with the patches below on top.

To take a new upstream release: create a fresh `platform` branch from the new
release tag and re-apply the patches (both patches are self-contained).

## Patches on `platform`

### `DISABLE_AUTH` — trusted-network access

`DISABLE_AUTH=true` makes every request run as this instance's administrator,
because the network already authenticates the caller. It is off by default and
does nothing unless set.

- `src/server/config/environment.ts` — parses the flag into `disableAuth`.
- `src/server/auth/trustedAccess.ts` — resolves the trusted identity and binds
  it to the request session.
- `src/server/server.ts` — mounts that middleware right after the session and
  CSRF middlewares, so every route, `requireAuth`, `requirePermission`,
  `requireAdmin` and `/api/auth/status` see a signed-in administrator.
- `src/server/auth/authMiddleware.ts` — `requireAPIToken()` answers as the
  trusted administrator instead of demanding a bearer token, so `/api/v1` and
  `/mcp` stay usable.
- `src/server/services/webSocketService.ts` — a Socket.IO handshake without a
  session or token resolves to the trusted administrator.
- `docs/configuration/index.md` — documents the variable.

Identity selection: the account named by `ADMIN_USERNAME` (default `admin`,
which bootstrapping creates with a full permission set) when it exists and is
active; otherwise the most recently active admin. With no active admin the
middleware answers 503 — there is deliberately no anonymous fallback.

Consequences worth knowing:

- MeshMonitor's login page, password change, MFA, passkeys, OIDC and API tokens
  still exist but are no longer part of the access path. Do not expose this
  container outside the tailnet.
- Sessions and CSRF still work normally; the session simply carries the
  trusted user's id.
- `DISABLE_AUTH=false` (or unset) restores stock upstream behavior exactly.

### Keyless basemaps — draw OpenStreetMap instead of keyless Carto

Carto's basemaps answer with HTTP 200 PNGs that carry an "API KEY REQUIRED"
watermark when no key is configured, so the browser cannot detect the problem
and a stored Carto tileset id silently renders a watermarked map.

- `src/config/tilesets.ts` — `resolveKeylessTileset(tileset, cartoApiKey)`
  substitutes the keyless `KEYLESS_FALLBACK_TILESET_ID` (`osm`) for any
  Carto-hosted tileset when no key is configured.
- `src/components/map/BaseMap.tsx` and `src/config/basemap3d.ts` — resolve
  through that helper, so the 2D Leaflet map, the mini-map and the 3D raster
  fallback all agree.

A stored tileset preference is untouched: it keeps its Carto id and is used
verbatim again once a key exists. MapLibre 3D keeps its own vector style; only
the raster fallback it substitutes changes.

## Build and deploy


`.woodpecker.yml` builds the image on pushes to `platform` and pushes
`docker-registry.apps.rory.technology/meshmonitor-fork:<commit-sha>`.

The deployment lives in `wkronmiller/meshmonitor` (Compose) and is rolled out
by `ansible-playbooks/playbooks/services/meshmonitor/deploy-meshmonitor.yml`.
Pin the image by commit tag and set `DISABLE_AUTH=true` there, not here.

## Testing

`vitest.config.ts` caps the run at 4 workers instead of Vitest's 75%-of-cores
local default, because this checkout is developed on a shared host. Measured
2026-12-21 (3510 files / 49,039 tests): the 75% default is 24 forks and held
host load average at ~72 (baseline 5-9) for the whole run; capped at 4 the same
suite passes in 27.5 min with 2.7 GB peak RSS and roughly +4 load average.
Set `VITEST_MAX_WORKERS=<n>` on an idle host or CI shard to change it.
`npm run test:changed` runs only the files affected by the current Git diff.

Per-file bootstrap is why more workers buy so little throughput: about 1.3 s of
every 1.9 s per file is worker spawn plus collection, and the suite is ~3500
files. `--no-isolate` removes most of that (6x on a 40-file sample) but breaks
the per-file module state the upstream suite assumes, so it stays off.

## License

Upstream MeshMonitor is BSD-3-Clause; this fork keeps that license.
