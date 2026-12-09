# Phase 17, L2a: empty states in the app's areas

Branch `feature/launch-empty-states`. Plan: `docs/LAUNCH_PLAN.md` (decisions 14 to 18, asked 9
December 2026). No migration and no flag: this changes how screens read, not what they do.

L2 is in three parts (decision 18). L2a is the shared empty state, the sweep that enforces it, and the
teammate app's eight areas: the inbox, Zoe, Knowledge, People, Reports (with the live dashboard),
Outbound, Workflows and the notifications panel. L2b does Settings, and L2c the messenger, the portal
and the help center. `/ops` and the sign-in pages are out of scope (decision 14).

## What was wrong

A workspace made by sign-up was opened screen by screen, as its owner and as an agent, empty and with
each load made to fail. Notes and screenshots of what it showed before are not kept in the repository.

- **Blank or misleading when new.**
  - The inbox list was blank: a teammate with no saved views got none, so there was no list at all.
  - Zoe › Content said "Nothing matches." with no search.
  - People showed a table header with nothing under it.
  - Knowledge said "Choose something to read" with nothing to choose.
- **Stuck or silent when a load failed.**
  - Zoe › Specialists stayed blank.
  - Notifications said "Loading…" for ever.
  - The live dashboard kept its grey placeholders.
  - Help centers showed the create form as if there were none.
  - Elsewhere the browser's own words ("Failed to fetch") reached the screen.

## The empty state (`agent/empty.tsx`)

One component, `EmptyState`, in three kinds (decision 15):

| Kind | When | Says | Role |
| --- | --- | --- | --- |
| `new` | nothing has been made yet | what goes here and how it gets here, with the one action that fills it | `group` |
| `none` | a search or filter matches nothing | that nothing matches, with a way to clear it (`NoMatches`) | `group` |
| `failed` | the load failed | plain words, with "Try again" (`LoadFailed`) | `alert` |

- It renders `data-empty="<kind>"`, an icon, a title, a sentence and at most one action (a button or a
  link). `compact` is the in-card version, for a list inside a page.
- **The action shows only to those allowed** (decision 16). A screen passes `action={null}` to someone
  who can't take it, and the sentence says who can.
  - The snapshot's capabilities gain `setup` (`workspace.manage`), which decides "Install the
    messenger" on the inbox and People.
  - Knowledge's "New article" follows the existing `canManage`.
- **Roles.** New and no-match states are `group`s named by their title, not `status`, because about 186
  places in the browser tests look for the page's one `status` or `alert`. Only a failure is an `alert`.
- `useLoad(load, deps)` gives a screen `{data, error, retry, loading}` for the simple case
  (notifications use it).
- **No sample data** (decision 17): an empty workspace says what goes where; it's never filled with
  pretend conversations.

### Failures in plain words (`agent/api.ts`)

- A read (GET) gives up after 20 seconds (`READ_TIMEOUT_MS`): "Relay took too long to answer. Try again
  in a moment." A write never does, since it may already have happened.
- No answer at all: "Relay can't be reached. Check your connection, then try again."
- An answer that isn't Relay's (a proxy's error page) or a refusal without words: "Relay is unavailable
  just now. Try again in a moment."
- Relay's own refusal keeps its words, as before.

## The screens

| Area | New | No matches | Failed |
| --- | --- | --- | --- |
| Inbox (views) | "No conversations yet", with "Install the messenger" for managers; another view says "Nothing in {view} yet" | "No conversations match" (Clear search); a status with none says "No {status} conversations here" | "Couldn't load conversations" or "your views" |
| Inbox (without saved views) | the same "No conversations yet" | | |
| Notifications | "No notifications" (compact) | | compact, in the panel |
| Live dashboard | "Nobody is waiting" and the cards' own notes, marked `new` | | whole page |
| Reports | each chart's own note, marked `new` | | each chart's own "Try again", marked `failed` |
| Outbound | "No outbound messages yet" (its "New message" is the header's, L2b) | by type or view, with "Show all content types" | whole list |
| Workflows | "No workflows yet" (its "New workflow" is the header's, L2b) | search and filter, cleared together | whole list |
| Run log | "No runs yet" | "No runs match" (Clear filters) | whole list |
| People and Companies | "No people yet" / "No companies yet", with "Install the messenger" for managers | "Nobody matches these rules" (Undo rule changes) | whole page |
| Knowledge | "Nothing in Knowledge yet", with "New article" for those who manage it | "No items match" (Clear search) | whole page |
| Websites, Help centers | "No websites yet" / "No help center yet" | | whole page |
| AI index, Content health | (dashboards: whole without data) | | whole page |
| Zoe | Content, Actions, Procedures, Specialists, Review, Knowledge gaps and Incidents each say what goes there | Content's search | every page that loads |

- People can tell "nobody yet" from "nobody matches": `readPeople` returns `anyone: {contacts,
  companies}` (two `EXISTS`, each one index probe).
- The inbox now makes a teammate's default views on first load when they have none. Before, that
  happened only when they had some already.
- Knowledge's tabs have addresses: `#knowledge`, `#knowledge/content`, `#knowledge/help-centers`,
  `#knowledge/websites`, `#knowledge/ai-index` and `#knowledge/health`. This fixes the "Get set up"
  step's link (L1b), which went nowhere.
- A refused search (400) stays a plain alert above the list, as the view search expects; only a load
  that failed becomes the failed state.
- **Kept as they were:** one-line notes inside sidebars, pickers, dialogs and cards ("No other
  conversations.", "None.", "No calls yet."). A full empty state would be too big there.
- **Removed:** the one-off empty classes `.pg-wf-empty`, `.pg-zoe-empty-card` and
  `.pg-zoe-incidents-none`.
- Zoe's review page: the "fixed by" picker said nothing when Knowledge couldn't be read. It now
  says so, and the gap can still be marked fixed.

## Tests

- **`tests/browser/empty-states.spec.ts`, the sweep.** A workspace made by sign-up, on its own ports
  (9278 and 9279). Its `SCREENS` table lists every screen of the eight areas.
  - **Happy path:** every screen shows its named new state (or a dashboard's `new` notes, or is a
    page whole without data), with no failure and no "Loading…" left. Then the inbox's "Install the
    messenger" opens Settings › Messenger, and "New workflow" opens the builder.
  - An agent invited by the owner sees the inbox's and Knowledge's empty states with no actions and
    no first run.
  - **No matches:** Knowledge's search, Outbound's type filter and the run log's outcome filter each
    say nothing matches and clear back.
  - **Failure path:** each screen's load answers 503. The screen must show `data-empty="failed"` with
    the server's words and "Try again", and trying again must bring it back. Then a proxy's HTML error
    page and a dropped connection are each told in plain words.
- **`tests/empty-states.test.ts`:**
  - `api()`'s words for no answer, a timeout, a proxy page and a refusal; reads time out and writes
    don't.
  - `readPeople`'s `anyone`.
  - Every one of Zoe's pages and Knowledge's tabs is in the sweep (so a new page fails until it's
    added).
  - The L2a screens import the shared component, use none of the removed classes, and never catch a
    failed load into an empty list.
- **Updated specs:** `knowledge-sync`, `zoe-review`, `zoe-monitors` and `view-search` look for the new
  names.

## Adding a screen

Give it `EmptyState`/`NoMatches`/`LoadFailed` from `agent/empty.tsx`. Pass the action only to those
who may take it. Then add the screen to `SCREENS` in the sweep. L2b and L2c extend the same table.
