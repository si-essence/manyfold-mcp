# manyfold-mcp

MCP connector for a self-hosted [Manyfold](https://github.com/manyfold3d/manyfold) 0.154.3 library. It calls the v0 JSON API over stdio and over stateless Streamable HTTP on localhost.

Manyfold is AGPL-3.0 software from manyfold3d/manyfold. This connector is MIT. It does not copy Manyfold source, the OpenAPI document, or upstream docs text. It is not affiliated with manyfold3d.

`spec/api-inventory.json` is a hand-written inventory: method, path, operation id, and a short purpose in our own words. It records 0.154.3, commit `adce31e41a1c32b97bc9ea859e4dd6ffeae91ed6`, AGPL-3.0, the sha256 of `app/api/v0/openapi.json`, and `routeTreeSha256` over that file plus `config/routes.rb`, `config/routes/oauth.rb`, and `config/routes/upload.rb`. `scripts/gen-operations.mjs` maps that inventory onto tool actions or exclusions and writes `src/operations.ts` and `manyfold.routes.json`. A route that is neither mapped nor excluded fails generation. Do not edit `src/operations.ts` by hand. `npm run ci` runs the generator with `--check`.

`MANYFOLD_URL` is required. There is no default origin. Send a personal access token, or an OAuth client-credentials token, as `Authorization: Bearer`. The credential is never placed in the URL. JSON calls send `Accept: application/vnd.manyfold.v0+json`. Paths are origin-relative (`/models`, `/collections`), not under `/api/v0`. The OpenAPI document itself is served at `/api/v0/openapi.json` and is not a tool.

## Setup

```bash
npm install
npm run ci
npm start
npm run start:http
```

`npm start` speaks stdio. `npm run start:http` serves Streamable HTTP at `http://127.0.0.1:3214/mcp` and `GET /health`. HTTP mode has no authentication of its own. Keep it on localhost.

Create an OAuth application in Manyfold with the client-credentials grant, or issue a personal access token. Doorkeeper scopes used here are `public`, `read`, `write`, `delete`, and `upload`. A missing scope is HTTP 403. A missing token is HTTP 401. Access tokens from the token endpoint expire (Manyfold's default is two hours). This client refreshes once on HTTP 401 when client credentials are configured.

```json
{
  "mcpServers": {
    "manyfold": {
      "command": "node",
      "args": ["dist/index.js"],
      "env": {
        "MANYFOLD_URL": "http://127.0.0.1:3214",
        "MANYFOLD_TOKEN": "...",
        "MANYFOLD_ALLOW_WRITES": "false"
      }
    }
  }
}
```

Prefer `MANYFOLD_TOKEN_FILE` (mode 0600) over `MANYFOLD_TOKEN`. The connector never prints the token.

Client credentials, used when you do not already have a token, or as a refresh source when a static token is also set:

```json
{
  "env": {
    "MANYFOLD_URL": "http://127.0.0.1:3214",
    "MANYFOLD_CLIENT_ID": "...",
    "MANYFOLD_CLIENT_SECRET": "...",
    "MANYFOLD_ALLOW_WRITES": "false"
  }
}
```

```bash
docker build -t manyfold-mcp .
docker run -p 127.0.0.1:3214:3214 \
  -e MANYFOLD_URL=http://127.0.0.1:3214 \
  -e MANYFOLD_TOKEN=... \
  manyfold-mcp
```

Do not put secrets in the image. The image is the connector only. It does not run Manyfold.

Regenerate the registry from the committed inventory.

```bash
npm run gen:operations
node scripts/gen-operations.mjs --check
node scripts/gen-operations.mjs --source-root /path/to/manyfold --check
```

`--source-root` checks the pinned sha256 values. It does not rewrite the inventory and it does not copy those files into this package.

`scripts/live-check.mjs` talks to a server over stdio. Set `MANYFOLD_URL`. Set `MANYFOLD_TOKEN` or `MANYFOLD_TOKEN_FILE`. The script unsets `DATABASE_URL`. It prints pass or fail lines only, and it redacts tokens and planted secrets. It does not run inside `npm run ci`. A missing token is a failure.

See `LIVE-CHECK.md` for what was actually called. That run used a local Manyfold 0.154.3 process on `127.0.0.1`, not a mock.

## Config

| Variable | Meaning |
| --- | --- |
| `MANYFOLD_URL` | Required. Origin only, `http` or `https`, no userinfo, query, hash, or path. Example `http://127.0.0.1:3214`. |
| `MANYFOLD_TOKEN` | Bearer token. Required unless `MANYFOLD_TOKEN_FILE` is set, or both client id and secret are set. Minimum 8 characters. |
| `MANYFOLD_TOKEN_FILE` | Optional chmod 600 file whose trimmed contents are the Bearer token. |
| `MANYFOLD_CLIENT_ID` | OAuth client id for the `client_credentials` grant. Must be set with the secret. |
| `MANYFOLD_CLIENT_SECRET` | OAuth client secret. Minimum 8 characters. |
| `MANYFOLD_CLIENT_SECRET_FILE` | Optional chmod 600 file used instead of `MANYFOLD_CLIENT_SECRET`. |
| `MANYFOLD_SCOPES` | Space-separated scopes posted to `/oauth/token`. Default `public read write delete upload`. |
| `MANYFOLD_ALLOW_WRITES` | Must be the literal `true` before a confirmed write is sent. |
| `MANYFOLD_PER_MINUTE` | Local request budget. Default 30. Cache hits do not spend it. Live-check sets 600. |
| `MANYFOLD_TIMEOUT_MS` | Upstream timeout. Default 20000. |
| `MANYFOLD_CACHE_TTL_SEC` | Read cache TTL. Default 0. Writes clear the cache. |
| `MANYFOLD_CONTACT` | Contact token in the User-Agent. Must not contain the credential. |
| `MCP_TRANSPORT` | `stdio` or `http`. `--http` overrides. |
| `PORT` | HTTP port. Default 3214. |

Invalid values are reported by field name and issue code. The rejected value is not included.

A static token is sent as-is. HTTP 401 does not retry unless client id and secret are also set, in which case the client exchanges once and retries the request once. With only client credentials, the first call exchanges, and one 401 refreshes and retries. The token request is `POST /oauth/token` with `grant_type=client_credentials`. Redirects are refused. There is no automatic retry for 429 or 5xx.

## Tools

Six action-field tools. `action` selects the operation. Unknown fields and fields that do not belong to that action are rejected before any HTTP call. The string `"true"` is not a boolean and is rejected.

| Tool | Actions |
| --- | --- |
| `manyfold_collections` | `list`, `get`, `create`, `update`, `delete` |
| `manyfold_creators` | `list`, `get`, `create`, `update`, `delete` |
| `manyfold_groups` | `list`, `get`, `create`, `update`, `delete` |
| `manyfold_models` | `list`, `get`, `create`, `update`, `delete` |
| `manyfold_files` | `get`, `create`, `update`, `delete`, `raw`, `replace` |
| `manyfold_uploads` | `capabilities`, `create`, `status`, `append` |

List calls accept `page`. Collections, creators, and models also accept `order` (`name`, `recent`, or `updated`), `creator`, `collection`, `q`, `tag` (repeatable), `missingtag`, and `library`. Groups accept `page` only. The server returns a Hydra collection: `totalItems`, `member`, and `view` with `first`, `prev`, `next`, `last`.

Public ids may be a bare id or a path. The client expands a bare id to `/collections/{id}`, `/creators/{id}`, or `/models/{id}` inside JSON-LD `@id` fields. A full URL is sent through and Manyfold may ignore it if it cannot recognize the path.

Writes (18) need `confirm: true` and `MANYFOLD_ALLOW_WRITES=true`:

| Action | Method | Notes |
| --- | --- | --- |
| `manyfold_collections` `create` | `POST /collections` | `name` required. Optional caption, description, links, creator, parent, preview. |
| `manyfold_collections` `update` | `PATCH /collections/{id}` | Omitted fields stay unchanged. |
| `manyfold_collections` `delete` | `DELETE /collections/{id}` | Destructive. Models in the collection stay. |
| `manyfold_creators` `create` | `POST /creators` | `name` required. |
| `manyfold_creators` `update` | `PATCH /creators/{id}` | |
| `manyfold_creators` `delete` | `DELETE /creators/{id}` | Destructive. |
| `manyfold_groups` `create` | `POST /creators/{creator_id}/groups` | `addMembers` are usernames, emails, or fediverse addresses. |
| `manyfold_groups` `update` | `PATCH /creators/{creator_id}/groups/{id}` | `addMembers` and `removeMembers`. |
| `manyfold_groups` `delete` | `DELETE /creators/{creator_id}/groups/{id}` | Destructive. |
| `manyfold_models` `create` | `POST /models` | `files` required. Each item needs id, name, type, and size from a finished Tus upload. A single loose file uses `name`. |
| `manyfold_models` `update` | `PATCH /models/{id}` | `keywords` replace tags. `collectionIds` replace membership. |
| `manyfold_models` `delete` | `DELETE /models/{id}` | Destructive. |
| `manyfold_files` `create` | `POST /models/{model_id}/model_files` | Attach finished Tus uploads. `files` required. |
| `manyfold_files` `update` | `PATCH /models/{model_id}/model_files/{id}` | `up` is `+y` or `+z`. |
| `manyfold_files` `delete` | `DELETE /models/{model_id}/model_files/{id}` | Destructive. |
| `manyfold_files` `replace` | `PUT /models/{model_id}/raw/{filename}` | Destructive. `contentType` must match the stored file. `contentBase64` is the body. The request path adds a `.manyfold_api_v0` suffix so Rails treats the call as the v0 API. The stored name is unchanged. |
| `manyfold_uploads` `create` | `POST /upload` | Tus create. `uploadLength` in bytes. Optional `uploadMetadata`. |
| `manyfold_uploads` `append` | `PATCH /upload/{id}` | Tus chunk. `uploadOffset` must match. `contentBase64` is the chunk. |

Reads that are not in that table: collection, creator, group, and model `list` and `get`; file `get` and `raw`; upload `capabilities` (`OPTIONS /upload`) and `status` (`HEAD /upload/{id}`).

`raw` returns `{ contentType, byteLength, truncated, base64 }`. Bodies over 65536 bytes are truncated in the tool result. The HTTP client stops reading at 1000000 bytes.

### Examples

Second page of models whose tag is `articulated`, newest first:

```json
{ "action": "list", "page": 2, "order": "recent", "tag": ["articulated"] }
```

Dry-run a collection (nothing is sent):

```json
{ "action": "create", "name": "Benchy shelf" }
```

Send it only when you mean to, and only if `MANYFOLD_ALLOW_WRITES=true`:

```json
{ "action": "create", "name": "Benchy shelf", "confirm": true }
```

Start a Tus upload, then append the first chunk:

```json
{ "action": "create", "uploadLength": 84, "uploadMetadata": "filename cXVlLnN0bA==", "confirm": true }
```

```json
{ "action": "append", "id": "upload-id", "uploadOffset": 0, "contentBase64": "c29saWQ=", "confirm": true }
```

Download a stored file:

```json
{ "action": "raw", "model_id": "model-id", "filename": "cube.stl" }
```

## Safety

Reads run without a write flag. A write is sent only when `confirm` is the boolean `true` and `MANYFOLD_ALLOW_WRITES=true`. That gate covers all 18 writes.

Omit `confirm`, or pass boolean `false`, and the tool returns a dry-run preview of method, path, query, and body. It sends nothing. `blocked` is false on that preview. `confirm: true` with writes disabled returns the same preview with `blocked` true and the reason `MANYFOLD_ALLOW_WRITES is not true. The write was not sent.`

The bearer token, OAuth client secret, client id when it is at least 8 characters, and passwords are redacted in logs, errors, previews, and tool results. Redaction covers the exact value, the percent-encoded form, and the JSON-escaped form. URL userinfo is stripped. Values under sensitive keys (`password`, `token`, `secret`, `authorization`, `credential`, `cookie`, `session`, and the same family, including `client_secret`) become `[redacted]`. A short credential (under 8 characters) forces a generic upstream message instead of a partial mask.

Delete removes the Manyfold record. Replacing raw bytes overwrites the stored file. Tus create and append store upload bytes on the instance. Creating a model from those uploads indexes them into the library.

HTTP status mapping: 400 and 422 are `input`, 401 is `unauthorized`, 403 is `forbidden`, 404 is `not_found`, 406 is `not_acceptable`, 429 is `rate_limit` (Retry-After is reported, the call is not retried), and 5xx is `upstream`.

Excluded on purpose:

| Route | Why |
| --- | --- |
| `GET /.well-known/nodeinfo` | Federation discovery, not library data. |
| `GET /nodeinfo/2.0` | NodeInfo server metadata. |
| `GET /oembed` | Embed lookup. |
| `GET /collections/{id}.oembed` | Embed card. |
| `GET /creators/{id}.oembed` | Embed card. |
| `GET /models/{id}.oembed` | Embed card. |

Not in the v0 JSON API, so they are not tools: libraries (HTML admin only), a standalone tag resource (tags are `keywords` on a model and `tag` / `missingtag` list filters), and `users/me`.

## Provenance and coverage

| | |
| --- | --- |
| Upstream | manyfold3d/manyfold 0.154.3, commit `adce31e41a1c32b97bc9ea859e4dd6ffeae91ed6` |
| License (upstream) | AGPL-3.0 |
| License (this connector) | MIT |
| OpenAPI pin | `app/api/v0/openapi.json` sha256 `7ca71106280aac4af8172bdc8c46966c0cdc9a87f753fe03f1ca08899314c0e1` |
| Route tree | sha256 `4148a2f77109b51053850eb674a93ca155411b664541b8ffca374f872a9c88cf` |
| Inventory routes | 36 |
| Mapped | 30 |
| Excluded | 6 |
| Tools | 6 |
| Actions | 30 |
| Write actions | 18, all confirm-gated |

Public docs at manyfold.app describe the v0 JSON API, OAuth client credentials, personal access tokens, and `Accept: application/vnd.manyfold.v0+json`. An instance serves the OpenAPI document at `/api/v0/openapi.json`. That document has no operation ids; this connector assigns its own. List filters `q`, `tag`, `missingtag`, and `library` are applied by the index actions and are included here even when the published OpenAPI text only lists `page`, `order`, `creator`, and `collection`. Route facts were written by hand after reading those sources. No upstream JSON, Ruby, or docs text is copied into this package.

## Rivals

Searches on 20 Nov 2026 found no MCP server whose tools talk to manyfold3d/manyfold.

- npm has no `manyfold-mcp` package. Results for "manyfold mcp" are the Model Context Protocol SDK and unrelated adapters.
- GitHub code hits for Manyfold are app integrations (a Prometheus exporter, a print-ops backend, a Home Assistant catalog), not MCP tool lists.
- [manyfold.ai](https://manyfold.ai) is a different product (agent hosting). It is not this 3D library.
- The MCP reference servers (filesystem, git, fetch, and the rest) do not speak the Manyfold API.
- MCPFold is an unrelated name.

This connector is the one that maps the v0 collection, creator, group, model, file, and Tus routes, with a confirm gate on every write.

## License

MIT. See `LICENSE`.
