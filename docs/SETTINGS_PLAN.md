# Settings: plan

A Settings area for everything built so far, after Beacon's (`app.beacon.com.ng`) and Intercom's. The user asked for it before phase 07 step C2b ("build a proper settings that everything that has been built so far links to and build mine"). Both products' settings were read in the browser, read-only: pages opened, nothing changed or saved.

- **From Beacon:**
  - a gear in the icon strip
  - a side menu grouped Personal, Workspace, Inbox and Platform
  - each page a title, one line on what it's for, a Save button, and cards of explained fields
- **From Intercom:** a home page of cards in groups, each a title and a line.

Approved on 3 October 2026 ("Yes, go ahead with all four"):
1. **Three steps,** S1, S2, S3, in that order.
2. **Who sees what:** everyone sees Personal; each workspace page shows only to those with its permission.
3. **Where things live:**
   - Macros, and later team settings, move into Settings, with their old buttons opening the Settings page.
   - Knowledge's pages stay in Knowledge, and Settings links to them.
4. **A `settings_v1` flag,** off by default and on for the local relay.

| Step | Scope |
|---|---|
| **S1: Frame and personal** | The gear, side menu, home of cards, page frame and addresses (`#settings/<page>`). Your profile (name, timezone, reply signature), Notifications (desktop and sound), Appearance (theme). Workspace › General (name, timezone, team language). Macros moved in. Links to saved views, help centers, websites and the AI index. |
| **S2a: Helpdesk, routing and time** | Teams and assignment (members, routing method, limits; moved from the Workload panel), office hours, SLAs |
| **S2b: Helpdesk, data** | Tags and conversation attributes (new server code), then ticket types (states, transitions and fields) |
| **S3: People and channels** | Teammates (a list with roles to change), roles and permissions, brands, messenger (appearance, greeting, identity verification, allowed websites, install snippet), customer portal |

**Left out until their phase**, with TODOs in `server/settings.ts`:

| Item | Phase |
|---|---|
| Inviting teammates, security, audit log, usage and billing | 16 |
| API keys and webhooks | 15 |
| Email and other channels | 12 |
| AI agent settings | 08 |

S2 was split on 3 October 2026 ("Yes, go ahead with all three"):
- **Teams aren't deleted** until a later step adds archiving.
- **Tags** are archived, never hard-deleted.
- **An attribute's type** is fixed once created.

S3 was split on 3 October 2026 ("Yes, go ahead with all four"):
- **S3a, people:** teammates and their roles; roles and permissions. It needs `teammates.manage`.
- **S3b, channels:** brands, the messenger and the customer portal. It needs `workspace.manage`.
- **Inviting and removing teammates** wait for phase 16.
- **Identity verification keys** are created and rotated by an operator until phase 16 security; S3b shows enforcement and key status.

Handoffs: `docs/SETTINGS_STEP1.md` (S1), `docs/SETTINGS_STEP2.md` (S2a), `docs/SETTINGS_STEP3.md` (S2b), `docs/SETTINGS_STEP4.md` (S3a), `docs/SETTINGS_STEP5.md` (S3b). The plan is complete.

## Searching Settings (December 2026)

The menu starts with a **Search settings** field. While the menu is hidden, the same field is at the top of Settings home instead, so only one is ever shown.

- **What it finds:** typing replaces the folded groups with the pages that match, best first, each named with its group. Settings home shows the same matches as tiles.
- **How it matches:** every word typed must start a word in the page's name, its other words, its group or its description. The name counts most.
  - The other words are `KEYWORDS` in `agent/settings-search.ts`, for words people use that a page doesn't, such as "password", "2fa", "dark mode" and "canned responses".
  - A new page that people would look for by another word gets an entry there. A test fails on an entry for a page that doesn't exist.
- **Keys:** Enter opens the best match. The arrows move through the matches, and Escape clears the search. Opening a page ends the search, and the groups come back with the page's group open.
- **No matches:** said with `NoMatches`, with "Clear search".
- **Permissions:** it searches only the pages `settingsOverview` lists for the teammate, so it never offers a page they can't open.

Tests: `tests/settings-search.test.ts` (matching, run against every page in `agent/settings.tsx`) and `tests/browser/settings-search.spec.ts`.

## Settings › Inbox, after Intercom (December 2026)

The Inbox group holds Intercom's six pages, in its order. Each one reuses what Relay already had:

| Page | Address | What it is |
|---|---|---|
| Team inboxes | `#settings/teams` | The teams page. Opening a team expands it in place, as on Intercom. |
| Assignments | `#settings/assignments` | Tabs over the same `teams` API: **Workload management** (each team inbox's method, limits and away rules; edited on the team) and **Teammate assignment** (each teammate's own limits). |
| Macros | `#settings/macros` | Unchanged. |
| Customizations | `#settings/customizations` | Every teammate's. The inbox's keyboard shortcuts, from `SHORTCUTS` in `agent/commands.tsx` (the same list as the `?` sheet), in cards. |
| Tickets | `#settings/ticket-types` | The ticket types page, with a card for each kind (customer, back-office, tracker). |
| SLAs | `#settings/slas` | Unchanged. |

The Helpdesk group is gone:
- Office hours moved to **Workspace**.
- Tags, Attributes and Custom objects moved to **Data**.
- Workflows moved to **Knowledge & AI**.
- Saved views moved to **Personal**.

Tabs on a Settings page use the messenger's underlined tab bar (`.pg-messenger-tabs`).

Next steps, each its own change:
- Assignments › **General** (default assignee, assigning to whoever replies, showing who else is viewing): done in
  `docs/SETTINGS_STEP6.md`, behind `assignments_general_v1` (migration 0126). Away mode (away reasons, automatic away,
  reassigning on unsnooze) is the next part of General, if wanted.
- Customizations › **Composer** (team mentions, recipient check, emoji picker, blocking pasted text).
- Macro folders and usage, if wanted.
