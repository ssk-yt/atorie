# The Cloud this fork develops against

A second Cloud on this machine for building collaboration (`docs/07-implementation-plan.md` §10),
apart from the one the work is shared on (`../openfigma-cloud`), whose data it never touches. Its
server runs from this checkout's source, so a change to `packages/cloud` takes effect on restart.

- `./up.sh` starts its services in Docker and the server from source, which migrates the database
  on start. The first run writes the secrets to `~/.config/openfigma/clouddev.env` and builds
  `./site`.
- `./site.sh` builds the sign-in and portal pages (`bun run build:cloud`) into `./site`.
- `./down.sh` stops the server and the services; the data stays in Docker volumes.

Its ports are `portfor openfigma-clouddev`'s block, on this machine only:

| Port | What |
|---|---|
| 21736 | Cloud server |
| 21737 | Object store (SeaweedFS S3) |
| 21738 | Mailpit's page |
| 21733 | Mailpit's SMTP |
| 21739 | PostgreSQL |
| 21731 | The second development editor, which stands for a second person |
