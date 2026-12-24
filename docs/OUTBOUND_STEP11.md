# Phase 13, step O7a: tooltips

Branch `phase-13/o7a-tooltips`. Plan: `docs/OUTBOUND_PLAN.md` (O7, decisions of 24 December 2026). Behind `outbound_tooltip_v1`, with `outbound_v1` and `segments_v1`. It is off by default, and on for the local relay. Migration `0138_outbound_tooltips`.

## What it does

**A ninth type of message, the tooltip** (Outbound › New message › Tooltip): text (300 characters), and an optional title and https link, on an element of the customer's own page.

**Which element,** in up to three ways, tried in order:

| Way | Finds | Lasts |
|---|---|---|
| A tag | the element its developer gave `data-relay-target="…"` | through a redesign, while the tag stays |
| A CSS selector | the first match that's showing | until the page's structure changes |
| The text on a button or link | the whole text, in any capitals | until the words change; not in another language |

**How it opens** (chosen in the editor):
- **When people point at the element,** or reach it by keyboard.
- **From a small "?" beside it.** People get this anyway on a phone, and where the element can't be reached by keyboard (a heading, a disabled button).
- Escape closes it. It can be moved into, and Tab goes to its link and on to the page's next control. A screen reader hears it.
- The side it opens on can be chosen; another is used where there's no room.

**It never floats over nothing.** It follows its element, and goes while the element is removed, hidden, covered, scrolled out of sight, or in one of the browser's own modal dialogs (which are above anything Relay can draw).

**Who gets one:** everyone in its audience, on the pages its rules allow, while it's live. It's always the latest version, so a correction reaches everyone.
- **Subscriptions apply,** and are checked on every page: opting out takes it away, opting in brings it back.
- **Limits don't:** no caps, no quiet hours, and it doesn't use up anyone's cap for other messages. It isn't metered, and Reports' outbound figures leave it out.
- A goal and a control group work as for other messages.
- 20 on a page at most, oldest first.

**Whether its element is there** (on the message, and in the list once something is wrong):
- **Not found:** no page has had it, and someone has spent ten seconds on one without it.
- **Gone missing:** pages had it, but nobody's has for two days, and at least five people have missed it since. A few people missing it is normal, as when it's in a menu they didn't open.
- It names the latest page without it, never what follows the "?".

**Not in this step:** choosing the element by clicking on the site (O8), images or video, A/B tests, and elements inside another site's frame or a web component.

## How it works

**Migration `0138_outbound_tooltips`** (additive): the type check allows `tooltip`, and `outbound_entries` has four columns: the version its element was looked for in, when it was last found, and when and where it last wasn't. They go with the entry when a person is erased.

**The rollback** (`db/rollback/0138_outbound_tooltips.sql`) pauses live tooltips. Their entries stay as sent, which the earlier code counts against caps, so other messages can wait up to the caps' days longer. None goes out sooner.

**Code:**
- **`lib/outbound.ts`:** `AnchorTarget`, and `tooltipProblems`.
- **`server/outbound-tooltips.ts`:** `dueTooltips` (who has which, each entered through `admit`), `tooltipAction` (opened, found, missing) and `tooltipStats` (the element's health).
- **`admit`** in `server/outbound.ts` skips caps, quiet hours and usage limits for a tooltip, and leaves tooltips out when it counts what someone has been sent. Subscriptions and the control group are unchanged.
- **Routes:** `POST /v1/messenger/due` also returns `tooltips`; `POST /v1/messenger/outbound` takes `opened`, `found` and `missing`. Both act only on the session's own person, and everyone merged into them.
- **`public/messenger/tooltips.js`** draws them, in one shadow root with `tooltip.css`. The loader fetches it the first time a page has a tooltip, from its own origin, which a site's content security policy already allows (one that allows scripts by nonce alone also needs `strict-dynamic`). It changes nothing on the page: it looks, listens and measures. A `MutationObserver` looks for elements again as the page changes, eight times a second at most.
- **Reports from a page are few:** an element found isn't reported again for a day.
- **The editor:** `agent/outbound-tooltip.tsx`.
- **Local relay seed (`exampleTooltips`):** "Tooltip: reply alerts" (live, on pages with "tooltips" in the address) and a draft, "Tooltip: asking for help".

## Trying it locally

Run `npm run dev:relay`, then:
1. Visit `/tooltips?user=jo` and point at "Enable reply notifications". Then reach it with Tab.
2. In Outbound, open "Tooltip: asking for help" and set it live. Reload the page: there's a "?" beside "Open support".
3. Change its selector to `#nothing` and publish. Reload the page and wait ten seconds: the message says its element hasn't been found.

## Checks

- **`tests/outbound-tooltips.test.ts`:**
  - **The rules:** every check in words.
  - **Through the API and the messenger's routes:** off by default; who and which pages; opting out and in; no caps either way; opened once; found, never found and gone missing; a new version; other people and another workspace refused; the control group; a visitor who signs in; 20 a page; a pause; erasure; the rollback.
- **`tests/reports.test.ts`:** a tooltip isn't counted as a message sent.
- **`tests/browser/outbound-tooltips.spec.ts`:** by mouse, by keyboard and on a phone; written and set live in the editor; the element moved, covered, behind a dialog, scrolled away, removed and put back; one that's never there reported; a selector no browser reads; opted out; the page itself unchanged.
