# Phase 17, L2c: empty states customers see

L2c gives the messenger, the portal and the help center the same three states as the agent app
(L2a, `docs/LAUNCH_STEP3.md`): **new** (nothing here yet, and what will appear), **none** (nothing
matches) and **failed** (couldn't load, with "Try again"). Its decisions (22 to 24) and the survey
behind them are in `docs/LAUNCH_PLAN.md`. No migration.

## The shared pieces

- **`messenger/empty.tsx`** has `Empty` (kinds new and none, a `group` named by its title, with an
  optional link) and `Failed` (an `alert` with the reason and a "Try again" button). The portal
  imports it from `../messenger/empty`. Both carry `data-empty`. Their styles (`.empty-state`) are in
  `messenger/frame.css` and `portal/portal.css` and use only neutral variables, so the brand colour
  stays where `palette()` puts it.
- **`agent/empty.tsx` stays the teammates'.** The customer bundles are separate, translated and in the
  brand's look.
- **Words** (decision 23) are in `messenger/strings.ts` and `messenger/strings-more.ts` in all eight
  languages, with Brazilian Portuguese overrides, and in `server/help-strings.ts` in its five. The
  tables are typed complete, so a missing translation fails the typecheck.

## The messenger

- **Conversations.** The list's load has its own state (`listLoad`). A failure shows `Failed` ("Couldn't
  load your conversations", with the request's reference when there is one) and "Try again" loads it
  again. It's never shown as "No conversations yet". Empty, it says "No conversations yet" with what
  will appear there, and no button, because the list's own "Send us a message" is in view (decision 21).
- **The home** shows its "Recent" section only when there are conversations.
- **Help hides until it's live** (decision 22). `boot.capabilities.help` is `helpAvailable`
  (`server/help-messenger.ts`), which now needs the brand's help center to be live. The help routes
  answer as unavailable for one that isn't. Without the capability the Help tab and both kinds of help
  card on the home aren't drawn. A switched-off help center used to be served in the messenger; now
  it isn't, which matches the public site.
- **The help space.** A failed load of the help home, a collection or an article shows `Failed` with
  "Try again". A live help center with no collections says "No articles yet", an empty collection says
  so, and a search that finds nothing is `Empty` kind none ("No articles match").
- **A messenger whose boot fails shows no launcher**, as before.

## Settings › Messenger

`readMessenger` returns `helpLive`. When Help is ticked but the brand's help center isn't live, the
Spaces list says Help is hidden until it is. The live preview shows what customers see: no Help tab
until the help center is live (`capabilities: { help: helpLive }`).

## The portal

- **The list.** Empty, it says "No requests yet" and what will appear there. When the brand has a live
  help center it links to it (decision 24). A failed load shows `Failed` with "Try again".
- **One request** that can't load shows `Failed` under the back button.
- **The page** (brand and session) that can't load shows `Failed`, and "Try again" reloads the page,
  since its start runs once.
- **Refusals stay plain.** A 4xx answer, other than a timeout (408) or rate limit (429), means trying
  again would get the same answer: someone else's request, an expired link. It's shown as the plain
  line it was, with no "Try again".

## The help center

- **Empty.** A home with no collections says "No articles yet" and that articles will appear once
  published. An empty collection says so.
- **Failures.** `helpSite` wraps the custom-domain lookup and both ways of serving a page in
  `unavailableOnFailure`. Anything unexpected gets `unavailablePage`, never the host's bare 500.
  - The page is answered 503 in the visitor's language, chosen from the help center's own five.
  - It has Relay's default look (`HELP_CSS` and the default `themeCss`, both hashed into the CSP) and
    needs nothing that just failed.
  - Its "Try again" link is the same address.
  - It's `no-store`, `noindex` and `retry-after: 30`.
  - Only `errorFingerprint(e)` is logged.

## Tests

- **`tests/browser/empty-states.spec.ts`** gains two tests for customers.
  - **The new workspace's messenger** runs on the local host's test page, which now takes
    `?workspace=…&brand=…`. A page made up by a route counts as public, so the browser won't let it
    load the local relay. The test checks:
    - no Help tab and no Recent;
    - the empty list;
    - a failed list, and "Try again" bringing it back;
    - Settings › Messenger's note.

    Then the owner makes a help center, and the test checks:
    - Help appears with "No articles yet";
    - a failed help load, and "Try again" bringing it back;
    - the public help center's empty home.
  - **The portal**: a failed list, "Try again", the empty list with its help center link, and a failed
    page that "Try again" loads.
- **`tests/empty-states.test.ts`**:
  - the 503 page: French, English for a language it hasn't got, Arabic right to left, the CSP, headers
    and link;
  - a help center whose database is down answers that page on both kinds of address, and the log
    holds no part of the error;
  - the customer files use `messenger/empty.tsx`, and Help needs the live help center.
- **`tests/help-search.test.ts`**: switching the help center off removes Help from boot, the help home
  and articles. Switching it on brings them back.
- **Updated specs**: `portal` (the empty list and its link) and `help-search` (the no-match state).

## Adding a customer-facing screen

Use `Empty` and `Failed` from `messenger/empty.tsx`. Write its words in every language of its table.
Add it to the customers' tests in `tests/browser/empty-states.spec.ts`.
