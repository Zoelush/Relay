# Phase 13, step O8b: building on the customer's site

Branch `phase-13/o8b-builder`. Plan: `docs/OUTBOUND_PLAN.md` (O8, decisions of 25 December 2026). Behind `outbound_builder_v1`, with `outbound_v1`, `segments_v1`, and `outbound_tour_v1` or `outbound_tooltip_v1`. It is off by default, and on for the local relay. Migration `0141_outbound_builder`.

## What it does

**"Build on your site"** is in the editor of a product tour and of a tooltip. The teammate chooses one of the workspace's websites and a page, which opens in a new tab with Relay's panel at its side.

**Choosing an element:**
- What's under the pointer is outlined and named. Pressing it chooses it, and the page never hears of the press.
- The arrow keys widen and narrow the choice, Enter chooses, and Escape stops.
- Relay works out up to three ways to find it again, the steadiest first: the developer's tag, its id, a test id or name, its words, its label or address, and last its place on the page. Each is checked on the page before it's offered.
- It warns when a way finds several elements, when only its place or only its words find it, and when it's an embedded page. Each way says how many it finds on the page they're on.

**Writing:** the panel has the editor's own fields. It saves the draft by itself.

**Moving about:** between choices the page works as usual. The panel stays when they go to another page in that tab, and can be moved to the other side. "Take people to /reports for this step" sets a later step's page.

**"Try it"** plays the tour (from the start, or from the step being written) or shows the tooltip on the real page, across pages too. A step that waits for an event moves on when the site sends it, or with "As if it happened". When it ends early the panel says at which step and why.

**Decided limits:**
- **Drafts only.** Setting live happens in Relay.
- **The link** works once, for one message, on one of the websites in Settings › Messenger. What's done with it is done as the teammate who asked for it, so it isn't one to share. The link and the panel both end two hours after the link was made. Closing the panel ends it at once. So does the teammate losing the permission, the website being taken off the list, the message being archived, or the flag being turned off. Relay support can't use it.
- **A changed draft is never saved over unasked.** The panel and Relay's editor both say who changed it, and offer "Use that version" or "Keep mine instead".
- **The visit doesn't count.** In that tab Relay doesn't start: no launcher, no messages, no visitor, no events. After the panel is closed, Relay is back from the next page.

**Not in this step:** building on a phone, elements inside embedded frames or a component's shadow root, and images or video.

## How it works

**Migration `0141_outbound_builder`** (additive): `outbound_messages` gains `draft_revision` and `draft_by`, and `outbound_builder_sessions` has one row for each link.

**The rollback** (`db/rollback/0141_outbound_builder.sql`) deletes the sessions, which ends every open panel. Drafts stay.

**Code:**
- **`server/outbound-builder.ts`:** `startBuilding` (the link), `openBuilder` (the code for a token, once), `readBuilder`, `saveBuilder`, `endBuilder`, and `assertRevision`, which the editor's own save uses too. The code and the token are kept only as hashes.
- **Routes:** `POST /v1/agent/outbound-builder` (the link) and `POST /v1/messenger/builder` (`open`, `read`, `save`, `end`), which answers only Relay's own page.
- **`public/messenger/loader.js`:** finds the code in the address, takes it out, and starts the builder in place of the messenger. A mark in the tab's `sessionStorage`, with no secret in it, does the same on the next page.
- **`public/messenger/builder.js` and `builder.css`:** the panel's frame, choosing, the ways, and the preview. They're loaded only in such a tab. A preview uses the customer's own `tours.js` and `tooltips.js`, with nothing sent.
- **`messenger/builder-panel.tsx`:** the panel, in a frame of Relay's (`builder.html`). It shares `StepEditor`, `Ways` and `TooltipContent` with the editor. Its token and unsaved work are in the frame's own storage.
- **The editor:** `agent/outbound-builder.tsx`.

## Security

- The panel's frame may only be held by the brand's allowed websites, and only while the flag is on.
- The site's code can't read the frame, so it can't read the token. It can never reach the Relay sign-in: the token opens one draft, and nothing else.
- What the site's own code could do is limited to that one draft. It could answer the panel in the page's place, or take the code from the address before Relay does. Nothing it writes goes live without a teammate setting it live in Relay.
- What the panel gets from the page (words, ways, paths) goes through the same checks as the editor's, and is drawn as text.

## Good to know

- The page must have Relay installed, and let its frames in (as the messenger already needs). If the site asks for a sign-in first, the code may be lost on the way: sign in, then open the page again from Relay.
- In a browser with no storage for frames, the panel works on one page at a time, and says so.

## Trying it locally

Run `npm run dev:relay`, then:
1. In Outbound, open "Tour: look around" (a draft) and press "Open the page" with `/tours`.
2. Choose "Open support" for the first step. The page doesn't open the messenger.
3. Press "Try it".
4. Close the panel, go back to Relay, and see the draft.

## Checks

- **`tests/outbound-builder.test.ts`:** off by default; who may, which messages and which websites; the panel's page framed only by those websites; a link that works once, on its own website, for two hours; only the draft's words, elements and steps changed, never what's live; a draft changed meanwhile, from both sides; each thing that ends it; another workspace refused; the rollback.
- **`tests/browser/outbound-builder.spec.ts`:** a tour built and tried across two pages, with no visitor or count, then set live in Relay; a tooltip; a step that waits for an event; a used link, another website, an element with no name, the keyboard, a draft changed meanwhile on both sides, a missing element, and an ended link.
