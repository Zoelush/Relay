# Phase 17, L1a: workspace addresses, and making a workspace

Branch `feature/launch-checklist`. Plan: `docs/LAUNCH_PLAN.md` (decisions 1, 8 and 9, asked 9 December
2026). Migration `db/postgres/0124_workspace_addresses.sql`, rollback
`db/rollback/0124_workspace_addresses.sql`. No feature flag: an operator command and the way a host
finds its workspace. A host without `RELAY_APP_DOMAIN` behaves exactly as before.

**Why this came first.** Every host was wired to one workspace (`RELAY_WORKSPACE_ID` in the bridge's
config), so a new workspace would have had nowhere to sign in. Before this step, every workspace was
seeded by a script.

## What it does

- **Each workspace has an address** (decision 8): `<address>.<Relay's domain>`. Locally that's
  `<address>.relay.localhost:<port>`; browsers send `*.localhost` to this machine.
  - **Where addresses live.** The map is in the reserved tenant `__addresses__`
    (`workspace_addresses`), under row-level security like every table and with no workspace row,
    like `__directory__`. Only `server/workspaces.ts` reads or writes it.
  - **What an address may be:** 3 to 40 lowercase letters, numbers and single hyphens, starting with
    a letter (also a database check). Relay keeps its own names (`www`, `app`, `api`, `status`, `ops`,
    `help`, `signup` and others).
  - **How a request finds its workspace.** On a host under `RELAY_APP_DOMAIN`, the bridge's signed
    proof names the address instead of a workspace (`workspaceClaim`).
    - The API turns it into the workspace (`workspaceFromProof`) before anything else runs. That
      applies to sign-in, invitations, single sign-on and every agent route.
    - An address nobody has answers `NO_WORKSPACE` (404).
    - A host without the domain, or outside it, still uses `RELAY_WORKSPACE_ID`.
    - A found address is remembered by the process, because addresses don't change.
  - **Isolation in the browser.** Sessions were already bound to their workspace (the token names
    it), and cookies are host-only. So a session from one address is signed out at another, and an
    invitation opened at the wrong address isn't valid.
- **Making a workspace** (decision 1; `createWorkspace`, `npm run workspace:create`).
  1. The address is claimed first, in its own transaction, so two operators can't take the same one.
  2. In the new workspace's own tenant, the operator is recorded as the actor, and the workspace is
     set up:
     - roles;
     - the brand, under the workspace's name, with its website as the messenger's allowed origin;
     - office hours;
     - an identity key;
     - every product flag on (the plan still decides what's included);
     - the plan (Starter unless the operator says otherwise).
  3. `workspace.created` is recorded in its audit log.
  4. An invitation goes to the owner, for the owner role, with a link to the workspace's address. The
     link is sealed until the sweep emails it, as invitations are ("Relay invited you to …").

  If anything fails after the address is claimed, the address is released and nothing is kept.
  - **Nobody is a teammate until the owner accepts.** `seedFoundation` can now skip its placeholder
    teammate, so no seat is taken by someone who isn't there.
  - **The command:** `npm run workspace:create -- --address acme --name "Acme" --owner-email … --as
    <operator>`, with optional `--owner-name`, `--website` and `--plan`. It refuses without `--as` or
    a connector key when deployed, so the link is never shown. Locally, with `--local`, it prints the
    link when there's no key.
- **Jobs for a new workspace run.**
  - Hosted, the sweep registers the last day's new addresses in the workspace registry. A workspace
    made by the command has had no request yet to register it.
  - Locally, the relay's loop sweeps every addressed workspace, not only `demo` and `other`.
  - The local demo workspace is also at `demo.relay.localhost`.

## Tests

- **`tests/workspaces.test.ts`** (5):
  - address rules;
  - the bridge's claim;
  - making a workspace: its foundation, no teammates, every flag on, the plan, the audit row by the
    operator, the sealed and queued invitation;
  - an address taken once, bad input, and a failure releasing the address;
  - the owner accepting at the right address only, a session refused at another address, and an
    unknown address;
  - the rollback.
- **`tests/browser/workspace-create.spec.ts`** (2):
  - the happy path: Acme made by an operator; the invitation emailed by the sweep; accepted at
    `acme.relay.localhost`, landing in Acme's own empty inbox as Ada; not signed in at
    `demo.relay.localhost`.
  - the failure path: the link opened at the demo's address is refused, and signing in at an address
    nobody has says so.
- **The operator command,** run against a throwaway local database: made, refused when the address is
  taken, refused without `--as`.

## Not done here

- **L1b:** self-serve sign-up (off by default), the first run and the "Get set up" checklist.
- **Changing an address** isn't possible yet. An address names its workspace for good, which is why
  lookups can be remembered. If it's ever added, it needs a redirect from the old address and an end
  to that remembering.
- **Hosted:** wildcard DNS and a certificate for `*.<domain>`, and `RELAY_APP_DOMAIN` on the app's
  host. See `docs/RUNBOOK.md`.
- **The messenger, the portal and help centres** keep their own addressing. This step is the
  teammate app's sign-in, invitations and inbox.
