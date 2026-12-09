# @paplico/partyserver-collab-server

PartyServer collaboration server for Paplico, running as a Cloudflare Worker with Durable Objects.
Yjs document synchronization and Supabase JWT authentication at the edge.

| Path                   | Durable Object   | Purpose                                     |
| ---------------------- | ---------------- | ------------------------------------------- |
| `/parties/main/:room`  | `DocumentServer` | Yjs sync, room metadata, document snapshots |
| `/parties/relay/:room` | `RelayServer`    | Stateless relay for E2EE sessions           |
| `/parties/lobby/:user` | `LobbyServer`    | Relay between one account's devices         |
| `/turn-credentials`    | —                | TURN servers for a signed-in device         |

## Deployment

There are two Workers, because each trusts the session tokens of one Supabase project only.

| Worker               | Deployed on push to | GitHub environment | Supabase project secret     |
| -------------------- | ------------------- | ------------------ | --------------------------- |
| `paplico-collab`     | `main`              | `prod`             | `SUPABASE_PROD_PROJECT_REF` |
| `paplico-collab-dev` | `dev`               | `dev`              | `SUPABASE_DEV_PROJECT_REF`  |

Manual deployment of either is also available via `workflow_dispatch` on the Actions tab.
The web app reaches a Worker through `NEXT_PUBLIC_PARTYKIT_HOST`, so the dev site must be given the host of `paplico-collab-dev`.

### Prerequisites

Add the following secrets to both the `prod` and the `dev` environment of the GitHub repository:

- `CLOUDFLARE_API_TOKEN` — an Account API token with `Workers Scripts: Edit` and `Account Settings: Read`
- `CLOUDFLARE_ACCOUNT_ID`
- `ROOM_SIGNING_SECRET` — must match the web app's, which signs the room tokens

The workflow uploads `ROOM_SIGNING_SECRET` as a Worker secret on every deploy. It also sets `SUPABASE_URL` from the repository secret in the table above, so the server verifies session tokens against that project's JWKS. The server refuses every connection while either is missing.

A device hands fonts to the account's other devices over WebRTC, and a TURN server relays that connection when the two networks cannot reach each other. To offer one, create a TURN key in the Cloudflare dashboard under Realtime > TURN Server. Write its key ID and secret to `TF_VAR_turn_key_id` and `TF_VAR_turn_key_api_token` in `infra/.env.dev` and `infra/.env.prod`, then apply each workspace. Terraform stores them as the Worker secrets `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`.

Without them, `/turn-credentials` answers 404 and the devices try STUN alone.

Supabase must sign session tokens with an asymmetric key, such as ES256. A shared-secret HS256 key is not published in the JWKS.

### Manual Deploy

```bash
npx wrangler login
yarn deploy      # paplico-collab
yarn deploy:dev  # paplico-collab-dev
```

Each script reads `SUPABASE_URL` from a file next to `wrangler.jsonc` and passes it to the Worker.
A deploy without it removes the variable, and the Worker then refuses every connection.
The files are not checked in:

| Script            | File        |
| ----------------- | ----------- |
| `yarn deploy`     | `.env.prod` |
| `yarn deploy:dev` | `.env.dev`  |

```
SUPABASE_URL=https://<project-ref>.supabase.co
```

## Local Development

`yarn dev` at the repository root starts this server with `wrangler dev` on port 1999.
Put the settings in `.dev.vars` next to `wrangler.jsonc`:

```
SUPABASE_URL=http://127.0.0.1:54321
ROOM_SIGNING_SECRET=...
```

## Compatibility Policy

This server maintains backward compatibility with the **previous 1 release (N-1)**.

### What this means

- The current server version (N) is guaranteed to work with clients built against the previous release (N-1).
- Clients older than N-1 are not guaranteed to work and should be updated.

### Scope

The Yjs sync protocol (provided by y-partyserver) is inherently stable. The N-1 compatibility covers custom additions:

- JWT authentication flow and token format
- Room metadata schema (Durable Object storage)
- Awareness state fields (cursor, user info)
- HTTP API (room metadata response format)

### Breaking changes

When a breaking change is unavoidable:

1. Deploy the new server with backward-compatible handling for N-1 clients
2. Deploy the updated client (Vercel)
3. After confirming all clients have updated, the compatibility shim may be removed in a subsequent release
