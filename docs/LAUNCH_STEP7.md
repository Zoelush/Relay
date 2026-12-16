# Phase 17, L3b: Relay supports Relay

L3b gives every teammate a way to write to Relay's own team from inside the app. Decisions 30 to 33
are in `docs/LAUNCH_PLAN.md`, with decision 4 from the first round. No migration.

## What a teammate sees

- **Help** is a new item in the account menu. It opens Relay's own messenger in a panel on the right
  of the app, with no launcher bubble over the inbox.
- **Signed in as them.** They don't type their name or email. They see their history with Relay's
  team, and replies arrive live.
- **One close.** While the messenger shows, its own close (or Escape) closes the panel. While it's
  loading or has failed, the panel has a close of its own.
- **When it can't open,** it says why, with "Try again":
  - without a sign-in email: "Help needs the email you sign in with…" (a password or single sign-on
    gives one);
  - with Relay's messenger switched off: "Relay's help isn't available just now. Try again in a
    while." It never shows the boot's own words about "this workspace", which would read as theirs.
- **Support access** sits under the messenger, for teammates who may manage security. It says whether
  Relay support can see the workspace, and grants 1, 7 or 14 days, or revokes. It uses the same
  route as Settings › Support access (`changeSupport`), so the plan gate, the audit and ending staff
  sessions are unchanged.
- **Who sees it:** every signed-in teammate (decision 32). Relay support's read-only session doesn't,
  and nor does anyone in Relay's own workspace, which would be writing to itself.

## How it works

- **Relay's own workspace** is a workspace in the same deployment, named by `RELAY_HELP_WORKSPACE`,
  with its brand from `RELAY_HELP_BRAND` (default `default`). Relay's team answers there, in its own
  inbox.
- **`POST /api/agent/help`** (`server/help.ts`, `openHelp`) does three things:
  1. Reads the teammate in their own workspace's transaction: their name, role, and sign-in email (a
     password's, else single sign-on's most recent).
  2. Reads Relay's workspace's identity key in that workspace's own transaction, and signs an HS256
     identity token with it (`helpToken`). The token lasts 5 minutes and carries:
     - `sub` `<workspace>:<teammate id>`, so the same email in two workspaces is two people;
     - email and name;
     - `attributes` `relay_workspace` and `relay_role`.
  3. Boots Relay's messenger with that token (`bootMessenger`, moved out of the public boot route
     unchanged).

  The API vouches for the teammate, so the boot skips the brand's website check. The public boot
  route keeps it: a workspace address still can't boot Relay's messenger on its own (a test checks).
- **The panel** frames the messenger's own page from the API's origin and hands it the boot, as the
  loader does on a customer's site. It keeps its own device token in the browser
  (`relay-help-device`).
- **The page address** sent is the app's, without the hash, so Relay's team never sees which
  conversation was open.
- **Framing:** `messengerAsset` serves a brand's page only to the brand's exact websites. For Relay's
  own workspace only, it also lets this deployment's workspace addresses frame it
  (`helpParent`: `<address>.<RELAY_APP_DOMAIN>` over https, or http on a localhost domain), and hosts
  named in `RELAY_HELP_PARENTS`. Nothing loads in the frame until the app hands it a boot.
- **What Relay's team learns** is the teammate's name, sign-in email, workspace id and role, and
  nothing about their conversations (decision 32). The two attributes are kept only where Relay's
  workspace defines them as customer attributes the messenger may write (the existing P4b1 rule). A
  test checks the token carries nothing else.

## Locally

- `npm run dev:relay` makes Relay's own workspace (`relay`, every feature, the two attributes). Its
  team is the fixture's own owner, so you can answer your own Help through the API. The demo owner is
  given a sign-in email (`owner@demo.relay.localhost`, with a password nobody knows), so Help opens.
- `startLocalRelay({ help: true })` does the same for specs. Others leave it off, so their menus are
  unchanged.
- The local agent page's CSP allows the API's origin in `frame-src`. The hosted app sets no CSP of its
  own today. If it gets one, it must allow the messenger's origin there.

## Tests

- **`tests/help.test.ts`**:
  - which hosts may frame Relay's messenger;
  - the identity token's claims, and nothing more;
  - Help shown only where it's set up, never in Relay's own workspace or to Relay support, and
    support access only for those who may manage security;
  - no sign-in email refused in words, with nothing written;
  - a boot that makes one person in Relay's workspace, with both attributes and the app's address,
    and nothing in the teammate's own workspace;
  - opening again is the same person;
  - the public boot's website check unchanged;
  - the frame page served to a workspace address only for Relay's workspace.
- **`tests/browser/help.spec.ts`**:
  - **Happy path:** the owner opens Help and writes. Relay's team sees who they are, their workspace
    and role, and answers. The answer arrives in the panel. They give support access for 7 days and
    revoke it, then close the panel with the messenger's close and open it again.
  - **Failure path:** an agent with no sign-in email is told why and offered no support access. With
    Relay's messenger switched off, Help says so in Relay's words, and "Try again" opens it once it's
    back.

## Deploying it

`docs/RUNBOOK.md` › "Relay supporting Relay (L3b)".
