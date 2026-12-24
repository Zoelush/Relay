# Phase 13, step O8a: product tours

Branch `phase-13/o8a-tours`. Plan: `docs/OUTBOUND_PLAN.md` (O8, decisions of 24 December 2026). Behind `outbound_tour_v1`, with `outbound_v1` and `segments_v1`. It is off by default, and on for the local relay. Migration `0140_outbound_tours`.

## What it does

**An eleventh type of message, the product tour** (Outbound › New message › Product tour): 1 to 20 steps shown on the customer's own site. Each step has:
- **What it says:** an optional title and a text.
- **Where it is:** beside an element of the page, or in the middle of the window. An element is found as a tooltip's is: a tag, a CSS selector or a button's text, up to three ways tried in order.
- **Its page (optional):** a page of the site (`/reports`). The tour takes people there if they're somewhere else.
- **What moves it on:** a button on the step, the person pressing the element, or an event from the site.
- **Where it goes:** the next step, any other step, or the end. A step moved on by a button can offer up to three, each going somewhere of its own.

**How it starts:**
- **By itself, once a person,** on the pages chosen, for its audience. This can be turned off.
- **From a checklist's task,** whose button can now start a tour.
- **From the site,** with `Relay("startTour", "its id")`. People can start a tour as often as they like.

**Limits:** a tour that starts by itself counts towards the caps, and waits for quiet hours, as other messages do. One people start themselves is held by no limit and counts towards none. It's there for them even if they've opted out, aren't in its audience, or are in its control group (whose numbers don't change). Tours aren't metered. As with posts and surveys, one that starts by itself waits while the workspace is over its limit for outbound chats.

**Across pages:** the tour goes on in the same tab. It ends when the tab is closed, or after 30 minutes away.

**When an element isn't there:**
- **The first step's:** the tour doesn't start, and the person still gets it another time. After ten seconds this is reported.
- **A later step's:** the tour waits ten seconds, then ends without a word and reports which step.
- An element that's covered hides the step until it's back. Scrolled away, the step waits at the foot of the window.

**On its page:** how many people took it, started it themselves, finished, closed it, left it, or were stopped by a missing element. For each step: how many were shown it, how many stopped there, and how many pressed each button. A step whose element isn't found is named there, and the list says "Element not found".

**Not in this step:** pointing and clicking on the site to build one (O8b), images or video, A/B tests, and mobile apps.

## How it works

**Migration `0140_outbound_tours`** (additive): the type check allows `tour`; `outbound_entries` gains `asked`, `tour_state`, `tour_step` and `tour_at`; and `outbound_tour_steps` has one row for each person and step.

**The rollback** (`db/rollback/0140_outbound_tours.sql`) pauses live tours. Entries and progress stay. The earlier code counts every entry against the caps, so other messages can wait up to the caps' days longer. None goes out sooner.

**Code:**
- **`lib/outbound.ts`:** `TourStep`, `tourProblems` (including steps nothing leads to) and `tourGoes`.
- **`server/outbound-tours.ts`:**
  - `dueTours`: what could start on this page. It enters nobody.
  - `startTour`: asks everything again, then goes through `admit`.
  - `resumeTour`: the live version on the next page, or nothing if it's been paused.
  - `tourAction`: what the person did.
  - `tourAbsent`, `tourStats`, and the editor's choices and checks.
- **`admit` has `asked`:** no control group, subscription, cap, quiet hours or usage limit for what people start themselves. Reports leaves these entries out.
- **Route:** `POST /v1/messenger/tour`. Another person's or another workspace's tour is not found.
- **On the page:**
  - `public/messenger/elements.js`: finding an element and placing a bubble, shared with tooltips.
  - `public/messenger/tours.js` and `tour.css`: loaded only when there's a tour, and drawn in a shadow root of their own.
  - The page is looked at, scrolled and listened to, never changed. The ring round an element takes no clicks.
  - Where they are is in this tab's `sessionStorage`, and is cleared when they sign out.
- **By keyboard:** the step takes the focus when they asked for the tour, pressed a button in it, or nothing had the focus. Otherwise it's read out. A step that waits for an element has a button that goes to it. Escape closes the tour.
- **The editor:** `agent/outbound-tour.tsx`. The element controls (`Ways`) are shared with tooltips.
- **People's data:** the tours a person took are in their data export, and are deleted when they're erased.
- **Local relay seed (`exampleTours`):** "Tour: welcome" (live, on pages with "tours" in the address) and a draft with choices, "Tour: look around".

## Trying it locally

Run `npm run dev:relay`, then:
1. Visit `/tours?user=grace-demo`. The tour starts beside "Open support".
2. Press Next, then "Enable reply notifications", and it goes on at `/reports`.
3. Run `Relay("startTour", "tour-welcome")` in the browser's console to see it again.
4. In Outbound, open "Tour: welcome" to see who got how far.

## Checks

- **`tests/outbound-tours.test.ts`:**
  - **The rules:** every check in words.
  - **Through the API and the messenger's routes:** off by default; its events checked; offered without using anyone's one time; started once; the caps both ways; opting out; each step, choice, event and ending; a new version; other people and another workspace refused; the control group; a checklist's task; a pause; the numbers; the data export; erasure; the rollback.
- **`tests/browser/outbound-tours.spec.ts`:** started by itself, by keyboard and across pages; closed; asked for from the site and from a checklist; written and set live in the editor; choices on a phone; an event; an element missing at the start and later, covered, and scrolled away; paused.
