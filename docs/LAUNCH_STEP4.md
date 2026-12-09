# Phase 17, L2b: empty states in Settings

Branch `feature/launch-settings-empty-states`. Plan: `docs/LAUNCH_PLAN.md`, decisions 14 to 18 and
19 to 21 (asked 9 December 2026). No migration and no flag.

L2a gave the app's areas the shared empty state (`agent/empty.tsx`, `docs/LAUNCH_STEP3.md`). L2b does
the same for all 58 Settings pages. L2c will do the messenger, the portal and the help center.

## What the survey found

Every Settings page of a new workspace was opened as its owner, then again with the page's own loads
failing.

- **No page offered "Try again."** A failure was a red line above whatever the page had: sometimes a
  half-drawn form, sometimes nothing.
- **When Settings' own list of pages failed,** the page asked for was never shown. Instead there was an
  error line above an empty Settings home.
- **Ticket types said "No ticket types yet"** when its attributes couldn't be read, and its editor
  quietly offered no fields.
- **Messenger fell back to the earlier editor** when its draft couldn't be loaded, as if drafts were
  off.
- **Team › Invitations disappeared,** invite form and all, when open invitations couldn't be read. A
  webhook delivery that couldn't be opened did nothing.
- **About 25 lists said only "None yet." or "No X yet.".** One, on Suppressions, still said email
  "arrives next (phase 12)".

## Failures (decision 19)

- `Frame` (`agent/settings-ui.tsx`) takes the page's load: `load={{ error, ready, retry }}`. While
  nothing is loaded and the load failed, the body is `LoadFailed` ("Couldn't load this page", the
  reason, and "Try again") under the page's title, and the Save button is hidden.
- Every page that loads passes it:
  - `useForm` (Profile, Notifications, General) returns `load`;
  - the shared hooks `useList` (Tags, Attributes, Ticket types) and `usePage` (Events,
    Subscriptions, Outbound limits) return `loadState`;
  - the rest pass their own `error`, data and `load`.

  A page with an inline effect (AI providers, App directory, Plan, Reporting, Usage) reloads
  through a `round` counter.
- `retry` clears the error and loads again. A failure while saving, after the page has loaded, stays
  the red line it was.
- **Settings' own list of pages.** When it can't be read, Settings shows "Couldn't load Settings" with
  "Try again", whichever page was asked for.
- **Messenger.** Only `MESSENGER_V3_DISABLED` means "drafts are off, use the earlier editor". Any other
  failure fails the page.
- **Smaller fixes:**
  - Ticket types says when attributes can't be read: fields can't be added until they are.
  - Invitations keeps its card, with a compact failed state.
  - Customer and company attributes each have their own failed state.
  - A webhook delivery that can't be opened says so.

## Empty lists (decisions 20 and 21)

Each list that can be empty uses the compact `EmptyState`. It says what goes there and why you'd add
one. None carries a button: each page already has its "New…" button or form in view, and two identical
buttons side by side confuse people and screen readers. The App directory is the exception: you can't
add to it there, so it links to Settings › Apps. A search or filter that matches nothing uses
`NoMatches` (Tags, Suppressions, the Audit log).

| Page | Empty state |
| --- | --- |
| Teams, SLAs | No teams yet; No SLAs yet |
| Tags | No tags yet (or No active tags, when all are archived); a search: No tags match |
| Attributes | No attributes yet; No customer attributes yet; No company attributes yet |
| Custom objects, Ticket types | No object types yet; No ticket types yet |
| Macros | No personal macros yet; No shared macros yet |
| Portal, Single sign-on | No custom domains yet; No domains yet |
| Email | No mail received yet |
| SMS, Voice, WhatsApp | No numbers yet; No consent recorded yet; No calls yet; No one has opted in yet |
| Suppressions | Nothing is suppressed; No channel to block on yet; a search: No addresses match |
| Events, Subscriptions | No events yet; No subscription types yet |
| API tokens, Webhooks | No tokens yet (the table was shown empty); No webhooks yet |
| Apps, App directory | No apps installed; You haven't registered an app; No apps in the directory yet |
| Data requests, Data protection | No data requests yet; No custom patterns yet |
| Links | No trusted domains yet; No blocked domains yet |
| Invoices | No invoices yet |
| Audit log | Nothing recorded yet; filters: No events match (Clear filters) |

- **Kept as they were:**
  - Lists inside one item: a number's templates, a type's fields, the ticket editor's field picker.
  - State notes such as "No card on file".
  - Pages that are only forms or dashboards (Profile, General, Sessions, Retention, Plan, Seats,
    Usage and others).
- The import's runs list stays hidden until a run exists. Its page is the form that starts one.

## Three L2a screens brought into line (decision 21)

Workflows, Outbound and Knowledge › Websites each showed their create button twice when empty: in the
header and in the empty state. Two identical buttons confused screen readers, and the specs that click
"New workflow", "New message" or "Add a website" passed only when an earlier spec had already made one.
Their empty states now carry no button. The sweep checks that each page has exactly one.

## Tests

- **`tests/browser/empty-states.spec.ts`.** `SCREENS` gains all 58 Settings pages (`settings(id,
  load, fresh)`, with `section(name)` for `settings?section=`). For each page:
  - in a new workspace it shows its named empty state, or is a form, with nothing left loading;
  - when its load answers 503 it shows the failed state with the server's words and "Try again", and
    comes back when retried.

  A new step fails Settings' own list of pages: Settings says so, and trying again opens Teams.
- **Link entries** (Saved views, Workflows, Zoe, Help centers, Websites, AI index, Content health) open
  where they're managed. The sweep (`linked(…)`) checks the page they land on, by its heading, and its
  empty state, rather than a heading that was there before they moved on. A Knowledge tab reached this
  way leaves the address at `/agent`, with no `#knowledge/<tab>`. That was already so, and L2b leaves
  it.
- **Two parts.** With nearly 90 screens, the "every screen" and "a load that fails" tests now each run
  as two tests, the app's areas and Settings, so each has its own time limit. Each check waits up to
  15 seconds, which a busy machine needs.
- **`tests/empty-states.test.ts`.** Every page `settingsOverview` lists must be in the sweep, so a new
  Settings page fails until it's added.
- **Updated specs:** `app-directory`, `apps` and `data-protection` look for the new names.

## Adding a Settings page

Pass `load` to `Frame`. Give each of its lists `EmptyState` (with no button if the page's own "New…"
is in view), and its searches `NoMatches`. Then add it to `SCREENS` with `settings(…)`.
