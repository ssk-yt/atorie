# This fork's Cloud

Upstream's published Cloud server on this machine, serving this fork's editor, reachable over the tailnet only, for sharing
designs to view and comment on (`docs/07-implementation-plan.md` §6, 3-1).

- `./up.sh` starts it and publishes two tailnet HTTPS ports: the server at
  `https://<machine>.<tailnet>.ts.net:28496`, and the object store browsers upload to at `:28497`.
  The first run writes the secrets to `~/.config/atorie/cloud.env`.
- `./site.sh` builds this fork's editor (`bun run build:cloud`) into `./site`, which the server
  serves in place of the image's own: a share link opens in this fork's editor, where a viewer
  can comment and no thread shows (§6, 3-2 and 3-4). Run it after changing the app.
- `./down.sh` stops it and takes the two ports down; the data stays in Docker volumes.
- Sign-up needs a verified email, and the server sends no real mail: Mailpit keeps it at
  `http://127.0.0.1:28498` (this machine only). `./verify-link.sh <email>` prints the link to
  hand to whoever signed up.

| Port | What | Reached from |
|---|---|---|
| 28496 | Cloud server | tailnet (HTTPS) |
| 28497 | Object store (SeaweedFS S3) | tailnet (HTTPS) |
| 28498 | Mailpit's page | this machine |
| 28493 | Mailpit's SMTP | this machine |
| 28499 | PostgreSQL | this machine |

The server runs on the host's network: the object store's address (`object_storage.endpoint`) is
the tailnet one browsers use, which only the host resolves. The image is pinned to the first
upstream release with every route this fork's editor calls (its upstream base sits between
`v0.17.0-beta.5` and `v0.17.0-beta.6`); move it with the fork's upstream merges.
