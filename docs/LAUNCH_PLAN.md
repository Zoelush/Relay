# Phase 17, part four: the launch checklist

Phase 17 (`docs/BUILD_PHASES.md`) has four parts:
- the Intercom importer (`docs/IMPORT_PLAN.md`), done;
- scale and graceful degradation (`docs/SCALE_PLAN.md`), done;
- observability and restore (`docs/OBSERVABILITY_PLAN.md`), done;
- the launch checklist, this part.

The build plan asks for `docs/LAUNCH.md`, covering:
- a security review and penetration test items;
- an uptime page;
- the incident process and on-call;
- support for Relay's own support tool;
- documentation completeness;
- onboarding for a brand-new workspace with zero data;
- the empty states for every screen ("a first impression; review every one").

**What's missing today.**
- There is no way to create a workspace (`TODO(phase 17)` in `agent/account-menu.tsx`). Every
  workspace so far was seeded by a script.
- There's no public status page.
- There's no way for a customer to reach Relay from inside Relay.

Earlier parts left these for the launch checklist:
- on-call and the incident process (`docs/RUNBOOK.md`);
- R2 object versioning, and rebuilding reporting's store for one workspace after a restore
  (`docs/OBSERVABILITY_STEP3.md`);
- the checks to make once Neon is provisioned (the restore role's grant, branch restore times).

## Decisions (asked, 9 December 2026)

1. **Workspaces are created two ways, with self-serve off by default.**
   - **An operator command** creates a workspace and emails its owner an invitation. It is how
     workspaces are made at launch.
   - **A public sign-up page** (`/signup`, Relay's own accounts): the email is verified by a link
     before anything is created, and the workspace starts on the trial plan (C10b). It's rate-limited,
     and stays off until deployment config turns it on.
2. **A new owner gets a short first run, then a checklist.**
   - On first sign-in, two questions: the workspace's name and its website.
   - Then a "Get set up" page whose steps tick themselves from real state:
     - the messenger installed;
     - a teammate invited;
     - email connected;
     - help content added;
     - Zoe turned on.
   - It can be dismissed, and is always reachable from the account menu.
3. **The uptime page is a separate Worker** on its own host, so it doesn't go down with Relay.
   - It serves a snapshot the sweep pushes each minute (O2's objectives), plus incidents staff post
     from `/ops`.
   - If snapshots stop arriving, it says so itself.
4. **Relay supports Relay.**
   - A Help item in the agent app opens Relay's own messenger, signed in by JWT as that teammate. It
     carries the workspace id and role as attributes, never conversation data.
   - Relay's team answers in Relay's own workspace. Granting support access (C7b) is offered from
     there.
5. **Every screen's empty state is swept and fixed.**
   - A browser sweep opens every area and page in a brand-new workspace, screenshots each, and fails
     on a screen with no empty state.
   - Each empty state says what belongs there and offers the next action.
   - The screenshots go in the step doc.
6. **The security review fixes what it finds.**
   - A written review of each surface against the code: sign-in, tenancy, inputs, secrets, headers
     and dependencies.
   - Automated checks join the tests: security headers on every page, origin checks on writes, no
     secrets in bundles, and a dependency audit.
   - Findings are fixed in this part. The penetration test items are a scoped list for an outside
     firm.
7. **Four steps**, each merged before the next. L1 was later split in two (decision 9):
   - **L1**: creating a workspace (the operator command and sign-up) and onboarding (first run and
     the checklist);
   - **L2**: empty states, every screen;
   - **L3**: the status Worker and Relay supporting Relay;
   - **L4**: the security review, the penetration test scope, the incident process and on-call,
     documentation completeness, and `docs/LAUNCH.md` itself, which gathers all of it.
8. **Each workspace has its own subdomain** (asked when L1 found every host fixed to one workspace).
   - A workspace is at `<address>.<Relay's domain>`. The address is chosen when the workspace is
     created and is unique.
   - The host's signed proof names the address. The API looks it up in a reserved directory tenant,
     and uses that workspace.
   - Sessions and cookies stay per subdomain, so workspaces are kept apart in the browser too.
   - A host still configured with one fixed workspace (`RELAY_WORKSPACE_ID`, as deployed today) keeps
     working.
   - Hosted, this needs wildcard DNS and a wildcard certificate.
9. **L1 is split into L1a and L1b:**
   - **L1a**: workspace addresses and resolving them, and the operator command that creates a
     workspace and emails its owner an invitation at its address;
   - **L1b**: the self-serve sign-up page (off by default), the first run and the "Get set up"
     checklist.

Taken as defaults for L1a, not asked:
- **A new workspace has every product flag on.** The plan decides what's included (`server/plans.ts`).
  Flags still default off in the schema and for anything made another way.
- **The plan is Starter** unless the operator gives `--plan`. Trials start from Settings › Plan, as
  before (C10b).
- **Addresses can't be changed or released** once a workspace exists. That's what lets lookups be
  remembered. Changing one would need a redirect, and is left until asked.

## Progress

- **L1a**: done locally (`docs/LAUNCH_STEP1.md`, migration 0124). Workspace addresses are resolved by
  the API from the host's signed proof, with single-workspace hosts unchanged. `npm run
  workspace:create` makes a workspace (no placeholder teammate, audited as the operator's) and emails
  its owner an invitation to its address. The sweeps now find new workspaces.
- **L1b**: not started.
- **L2**, **L3**, **L4**: not started.
