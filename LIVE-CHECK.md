# Live check

Checked 20 Nov 2026 (Accra, same as the box clock). The connector talked to a real Manyfold 0.154.3 process. It did not talk to a mock. There is no `mock-server.mjs` and no `BLOCKER.md`.

Upstream checkout: `/workspace/tools/manyfold/src` at commit `adce31e41a1c32b97bc9ea859e4dd6ffeae91ed6`. Listener: `http://127.0.0.1:18765` only. `DATABASE_URL` was unset. The app database is sqlite at `/workspace/tools/manyfold/runtime/manyfold.sqlite3` (`DATABASE_ADAPTER=sqlite3`). Redis is `redis://127.0.0.1:6379/1`. The library directory is `/workspace/tools/manyfold/runtime/library` and holds a 141-byte ASCII STL, `cube.stl`.

Two runs, with `stop.sh` then `start.sh` between them, were each **37 passed / 0 failed**. The port stayed 18765. Nothing was staged or published.

## What is real, and what is a stand-in

The HTTP API is Manyfold. Puma, Sidekiq, Doorkeeper, Tus, and the sqlite library are the upstream app.

These parts are not upstream binaries:

| Piece | What ran |
| --- | --- |
| Ruby | No system Ruby. Portable Ruby 3.4.13 from a prebuilt tree. The binary expects `/opt/hostedtoolcache/Ruby/3.4.13/x64`. That path is not writable on the host, so `with-ruby.sh` enters a user namespace, mounts a tmpfs on `/opt`, and bind-mounts the tree there. |
| Gems | `bundle install` completed (native extensions compiled with `/workspace/tools/harbor/bin/make` and the system `gcc`). Groups `mysql`, `postgres`, `development`, and `test` were left out. Gems live under `runtime/bundle`. |
| `f3d` | Not installed. `runtime/bin/f3d` is a stand-in. `f3d --list-readers` prints `model/stl` so the app can boot. It does not render meshes. |
| ImageMagick | Not installed. `runtime/bin/magick` is a stand-in. `magick -list format` prints `PNG JPEG GIF WEBP`. It does not convert images. |
| Postgres | Client `psql` exists. No Postgres server was started. |
| Docker | Not used. |

`PUBLIC_HOSTNAME` is unset, so file and model URLs in JSON say `localhost:3214` even though this process listens on 18765.

## How to repeat

```bash
/workspace/tools/manyfold/start.sh
cd /workspace/connectors/manyfold
export MANYFOLD_URL=http://127.0.0.1:18765
export MANYFOLD_TOKEN_FILE=/workspace/tools/manyfold/runtime/api.token
export MANYFOLD_PUBLIC_TOKEN_FILE=/workspace/tools/manyfold/runtime/public.token
export MANYFOLD_CLIENT_ID_FILE=/workspace/tools/manyfold/runtime/oauth.uid
export MANYFOLD_CLIENT_SECRET_FILE=/workspace/tools/manyfold/runtime/oauth.secret
unset MANYFOLD_TOKEN DATABASE_URL
npm run live-check
/workspace/tools/manyfold/stop.sh
```

`start.sh` is idempotent. It unsets `DATABASE_URL`, starts Redis only if `127.0.0.1:6379` is down, and starts Puma and Sidekiq only if health or the worker pid is down. `stop.sh` signals only pidfiles under `runtime/`. Token files are mode 0600. Do not print them.

Manyfold rate-limits `POST /oauth/token`, `POST /models`, and `POST /models/{id}/model_files` to 10 calls per 3 minutes, per client IP, in Redis. A second live check started inside that window fails its client-credentials step. Wait for the window, or restart Redis so the counter is gone.

The script sets `MANYFOLD_PER_MINUTE=600` and `MANYFOLD_CACHE_TTL_SEC=0` on the connector. A missing token exits 1. Printed lines are redacted.

## What passed

37 checks each run.

Reads: tool list, model list (`q=cube`), model list page 2, model get, file get, raw STL bytes (141 bytes), collection list, creator list filtered by a tag that matches nothing, Tus `OPTIONS`.

Writes with `confirm: true` and `MANYFOLD_ALLOW_WRITES=true`: collection create, update, and delete; creator create and delete; group create, update, and delete; Tus create, append, and status; model create from that upload (the STL showed up under `hasPart`); model update; file caption update; raw replace; model delete. The temporary creator, group, collection, and model were removed before the run finished. The seeded cube model was left in place.

Also: a collection create with no `confirm` is a dry-run and sends nothing; the same create with `confirm: true` while writes are off is blocked and sends nothing; a bad bearer token returns 401; a public-scope token returns 403; client credentials (`MANYFOLD_CLIENT_ID` plus the secret file) can list collections.

`files` `create` and `files` `delete` were not called on this server. The Vitest guard matrix still sends both, against a fake `fetch`.

## Codes

| Status | On this Manyfold | Through the connector in the live check | Unit tests |
| --- | --- | --- | --- |
| 200, 201, 204 | Returned for reads, creates, updates, Tus, and deletes | Yes | Fake `fetch` in the guard matrix |
| 401 | Bogus `POST /oauth/token` returns `invalid_client` until the limit trips. A bad bearer token returns `Failed to Login` | Bad-token tool error is `[unauthorized]` | Mapped, including a token echoed in the body |
| 403 | Public-scope token on a read that needs `read` | Tool error is `[forbidden]` | Mapped |
| 404 | Missing model. The body is the HTML error page | Tool error is `[not-found]` | Mapped |
| 406 | `GET /collections` with `Accept: application/json` | Direct `fetch` only. Tool calls always send `application/vnd.manyfold.v0+json`, so they do not produce 406 | Mapped as `not_acceptable` |
| 422 | `POST /creators` with name `!!!` returns JSON `slug` errors | Tool error is `[input]` | Mapped |
| 429 | Twelve bogus token posts in a row. The last ones are 429. The connector is not on that path | The script sees the status. It does not retry | Mapped as `rate_limit`, with `Retry-After`, and the call is not retried |
| 400 | Not produced on purpose | Not in these two runs | Mapped as `input` with a simulated body |
| 5xx | Not in the two green runs | Not in the two green runs | 500 is mapped as `upstream` and is not retried |

The `STATUSES` line printed by the script is only the direct `fetch` calls: `401,406,429`. The 403, 404, and 422 rows above went through the MCP tool.

A file update that set `up` to `+y` was tried before these two runs and returned HTTP 500. The server log was `Shrine::FileNotFound` inside `ModelFile#check_derivatives!` after `y_up` changed. The `f3d` stand-in cannot build a preview either. The green runs update the caption only. Do not treat an `up` change as verified.

A raw `PUT` whose path ends in `.stl` is format `stl`. Rails then does not treat the request as the v0 API and rejects it as CSRF (HTML 422). The connector appends `.manyfold_api_v0` on replace only, keeps `Content-Type` as the file mime, and sends the vendor `Accept`. The stored filename is unchanged. That replace returned success in both green runs. `GET` raw does not add the suffix.

## Not live-tested

- ActivityPub and other federation.
- The HTML UI, library admin, and user settings.
- `users/me`. The v0 JSON API has no such route.
- A tag resource. Tags are model `keywords` and list filters.
- oEmbed and NodeInfo (excluded from the tool registry).
- `manyfold_files` `create` and `delete` against this process.
- Changing mesh `up`, thumbnails, or any real `f3d` / ImageMagick conversion.
- Postgres, MySQL, and Docker.
- Signed download or write URLs (`sig`).
- A 400 or 5xx response from this process during the two green runs.
