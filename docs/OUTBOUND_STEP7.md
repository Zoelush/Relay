# Phase 13, step O5: A/B tests

Branch `phase-13/o5-ab-tests`. Plan: `docs/OUTBOUND_PLAN.md` (O5, decisions of 22 December 2026). Behind `outbound_ab_v1`, with `outbound_v1` (and the type's own flag). It is off by default, and on for the local relay. Migration `0134_outbound_ab_tests`.

## What it does

**An A/B test is part of a message** (the editor's "A/B test" section, "Add an A/B test"):
- **Two versions of the content** (decided: content only; two, A and B). A is the message's own content and B is the test's. B starts as a copy of A, and "Version A" and "Version B" above the content switch between them.
- **Every type can be tested:** a chat's text, a banner's text, button and whether it closes, a post, an email's subject, preview text and body, a text's wording, and a WhatsApp broadcast's template and values.
- **Everything else is shared:** audience, schedule, delivery, re-entry, caps, quiet hours, subscription type, goal and control group.
- **"Send a test"** (emails) sends the version being edited.

**It is checked like the message itself:**
- "Write version B, or remove the test.", and B's own problems, each prefixed "Version B: " (A's are said once, as A's).
- "Version B is the same as A: change it, or remove the test."
- "An A/B test needs a goal to decide it." (decided: the message's goal decides).
- "An A/B test needs someone to enter once, or once a period."
- The expected rate is 0.1% to 95%, and the difference is 0.1 to 50 points.
- Too small a difference: "A difference that small needs N people in each version: look for a larger one." (over 500,000).
- "A/B tests are not enabled for this workspace." while the flag is off.

**The size:**
- The editor asks for the goal rate expected (default 10%) and the smallest difference worth finding, in points (default 5).
- It shows the size each version needs as they're typed: the two-proportion size for 80% power at 5% significance, two-sided. 10% against 15% needs 683 in each.
- It is fixed in the version that goes live.

**The split:**
- People outside the control group are split 50/50 by a second stable hash of the person and the message, so nobody switches.
- Their entries carry `variant` `a` or `b`. The control group stays `control`, and a message without a test keeps `message`.
- What each person is shown or sent is their entry's version's content.

**A running test is locked:**
- While the live version has a test, its two versions, its size and its goal can't change. The editor disables them and says so.
- Publishing a change to them is refused: "A running A/B test's versions and goal stay as they are: send only A or only B to change them."
- Anything else (the audience, the schedule) can still change, as a new version of the same test.

**The readout** (under Numbers, "A/B test (running)" or "(ended)"):
- For each version: its people, how many are measured, and how many of those reached the goal.
- **Only people whose goal window has closed are measured,** the first of each version up to the size, by when they entered.
- **Until both versions reach the size it says "Not enough data yet: X of S in A, Y of S in B."** It gives no rates and no early winner.
- **At the size:** a two-proportion test at 5%, with a 95% interval for the difference.
  - "B reached the goal more often: X points more (between L and H)." (or A).
  - "No clear difference between A and B (B minus A: between L and H)."
- **Each version against the control group,** when there is one: the message's existing goal readout (100 in each group, its 95% interval).
- The message's own goal line counts A and B together as those sent it.

**A manager chooses** (decided: the readout reports, a teammate chooses):
- "Send only A" or "Send only B", at any point; the one the readout backs is highlighted.
- It publishes a new version with the chosen content as the message's own and no test. The draft becomes the same.
- **People already in keep their version.** People who enter later get the chosen one, as `message`.
- The test's readout stays on the message, as ended.
- "Who it reached" shows each person's version and letter ("Version 1 · B").

## How it works

**Migration `0134_outbound_ab_tests`** (additive):
- The `outbound_entries` variant check allows `a` and `b`.
- The flag `outbound_ab_v1` is off.
- **The rollback** (`db/rollback/0134_outbound_ab_tests.sql`): entries in A or B become `message`, so the message's numbers and its goal against the control group still count them. The earlier code ignores a definition's `test`, so a live test ends on A. The variant check is left wide.

**Code:**
- **`lib/outbound.ts`:**
  - `AbTest`, and `test` in `OutboundDefinition`.
  - `testProblems` (in `outboundProblems`).
  - `entryDefinition` (a version's definition for a variant).
  - `sampleSize`, `abReadout` and `variantOf`.
- **`server/outbound.ts`:**
  - `admit` and `enter` take the variant (an existing entry's, else `variantOf`) and deliver the variant's definition.
  - `dueBanner`, `outboundAction` and `versionOf` read it by variant.
  - `problemsHere` checks B where A is checked (the flag; the subscription, brand, attributes and template for B's content), and save checks B's links too.
  - Publish locks a running test and fixes its size.
  - The new `choose` action.
  - `stats` adds `test` (`testReadout`); the choices add `abTests`.
- **The other consumers** read the entry's variant: `server/email-campaign.ts` (the email, its clicks, unsubscribes and reply's conversation), `server/outbound-posts.ts` (the post and its reply), `server/outbound-broadcasts.ts` (the text or template, and the reply's conversation), and `server/channels.ts` (a test workspace's record).
- **UI** (`agent/outbound.tsx`):
  - `ContentEditor` (the type's editors, lifted out to serve A or B), with the version switch.
  - `AbTestFields` (add, the rate and difference with the size, remove, locked while running).
  - `AbReadout` in `StatsView`.
  - The letter in "Who it reached".
  - Styles in `agent/inbox.css`.
- **No new tables or routes:** `server/test-copy.ts`, `server/erasure.ts` and the route policy are unchanged. A test lives in the definition and the variant on the entry.
- **Local relay seed:** a banner draft, "Shared reports: which wording?", with a test of two wordings decided by "exported report" within 14 days. It is seeded for `npm run dev:relay` and the O5 spec only (`exampleAbTest`), so other specs' counts are unchanged.

## Trying it locally

Run `npm run dev:relay`, then:
1. Open Outbound and open "Shared reports: which wording?". Switch between Version A and Version B, and see the size each needs (683). Change the difference to 30 points: it needs 29.
2. Choose "Set live". The content and test are locked, and the readout says "Not enough data yet: 0 of 29 in A, 0 of 29 in B."
3. Visit the site as a few customers (`/?user=anyone`): each sees one wording. "Who it reached" shows each one's letter.
4. Choose "Send only B": version 2 is live with B's wording and no test, and the readout says it ended.

## Checks

- **`tests/outbound-ab.test.ts`:**
  - **The checks:** no goal, B the same as A, B's own problem prefixed (and A's said once), re-entry, the rate, the difference, too small a difference.
  - **The pure parts:**
    - each variant's content;
    - the size (683; 29);
    - the split, stable and about even (1,000 people);
    - the readout before the size (no rates), B ahead, A ahead, no clear difference.
  - **Through the API:**
    - Off by default, refused in words, then on.
    - The size fixed at go-live.
    - 100 visitors, each shown their version's banner text and whether it closes.
    - The lock (versions, goal), with other changes still allowed.
    - The readout: nothing until windows close, then B ahead from the first 29 of each.
    - Choosing: a bad variant refused, another workspace refused, B chosen, a later visitor shown B as `message`, someone already in A still shown A, and choosing again refused.
    - A chat's text by variant.
    - The rollback.
- **Each type's content by variant**, in its own test: the post in `tests/outbound-posts.test.ts`, the email's subject, preview text and body in `tests/outbound-email.test.ts`, the text and the WhatsApp template's values in `tests/outbound-broadcasts.test.ts`.
- **`tests/browser/outbound-ab.spec.ts`** (ports 9346 and 9347):
  - **Happy path:** the seeded test shows both versions and the size. It is set live (locked, read out), customers are shown one version each until both have been seen, and the readout counts them and waits. "Send only B" makes version 2, and the next customer sees B.
  - **Failure path:** a test without a goal is refused in words and stays a draft. Too small a difference shows the size it would need and is refused. B the same as A is listed. A running test's goal change is refused in words, and no version is added.

## Not included

- More than two versions, or testing anything but content (decided).
- Switching to the winner automatically, "test on a share, then send the winner", and sequential testing that can stop early.
- Opens, clicks or reads as the measure: the goal decides.
- **Point 8, the lead token** (`docs/OUTBOUND_STEP4.md`): now O4d, `docs/OUTBOUND_STEP17.md`.
