# Phase 13, step O9a: series

Branch `phase-13/o9a-series`. Plan: `docs/OUTBOUND_PLAN.md` (O9, decisions of 25 December 2026). Behind `outbound_series_v1`, with `outbound_v1` and `segments_v1`. It is off by default, and on for the local relay. Migration `0142_outbound_series`.

## What it does

A series is a planned path of messages that each person goes through at their own pace. It's in **Outbound › Series**, drawn on a canvas like the workflow builder's.

**Who enters:** whoever matches a segment and rules, as soon as they match, or when an event happens. The panel says how many match now.

**Blocks:**
- **Message:** a chat, banner, post, email, text, WhatsApp message, survey or tour, written in the series with the same editors as elsewhere. Only the types the workspace has on are offered.
- **Wait a set time:** 1 minute to 180 days.
- **Wait until something happens:** rules become true, an event happens, or they do something with an earlier message. It has a time limit, with its own way on.
- **Condition:** up to 5 ways, tried in order, and "Everyone else".
- **Split by chance:** 2 to 5 ways, in percentages. The same person always goes the same way.
- **Exit:** the end.

**Going on from a message:**
- An email, a text or a WhatsApp message: once it's sent.
- A chat, banner, post, survey or tour: once it's seen. After 7 days unseen (1 to 90) it isn't offered any more, and they go on by "Not seen", or by the usual way if that leads nowhere.
- Someone who isn't subscribed to it skips it and carries on. One that a limit or quiet hours hold waits.

**Leaving early:** at the goal, at once, and when they stop matching who it's for (unless that's turned off). What was still waiting to reach them isn't sent, and a banner or survey that's up is taken down.

**Going through again:** not unless it's allowed, and then 1 to 365 days after they last left.

**What's shown:**
- On each block, how many are there now, and how many went each way.
- **People:** everyone in it, or those at one block. For one person: every step, when, and why, in words. Their path is lit on the canvas.
- **Results:** the goal in the series against the control group, who get nothing from it, and each message's numbers.

**Changing a live one:** the changes are a draft until published. People already in it finish the version they started. Pausing holds everyone where they are, and the time it was paused doesn't count towards their waits. Archiving takes everyone out.

**Decided limits:**
- 50 blocks. A path only goes forward, so nobody can go round for ever.
- Not in a series: news, tooltips and checklists, which people open themselves, and A/B tests of one message (use a split).
- An event from before the series first went live starts nothing, even if Relay is told of it later.
- Links to workflows (starting a series from one, triggers for joining and leaving a segment, a page visit starting a conversation) are O9b (`docs/OUTBOUND_STEP16.md`).

## How it works

**Migration `0142_outbound_series`** (additive): `outbound_series` (the draft, its layout and state), `outbound_series_versions` (published, never changed), `outbound_series_members` (each time someone goes through) and `outbound_series_steps` (each block they left, which way and why). `outbound_messages` gains `series_id`, and `outbound_entries` gains `series_member_id`. A trigger wakes a member when their message is sent, seen, clicked, replied to or finished.

**The rollback** (`db/rollback/0142_outbound_series.sql`) archives series' messages, so code from before it can't send them, and pauses live series. The tables stay.

**Code:**
- **`lib/series.ts`:** what a series is, what stops one going live (`seriesProblems`, shared by the editor and the server), and its layout.
- **`server/outbound-series.ts`:** entering, going on (`step`), leaving, and everything the screens read. A message block is an `outbound_messages` row of the series' own, with the delivery mode `series`, so **every message still goes through `admit`** with the usual limits. The Outbound list, the public API and the site builder leave these rows out.
- **When people go on:** nothing polls each person. `due_at` says when to look next: when a wait ends, when the trigger wakes them, or when an event arrives (`seriesOnEvent`). The minute's sweep (`seriesSweep`) takes who's due, at the workspace's pace.
- **Routes:** `GET /v1/agent/outbound-series`, `GET /v1/agent/outbound-series-people`, and `POST /v1/agent/outbound-series` (`create`, `save`, `publish`, `pause`, `resume`, `archive`, `audience`, `test`). All need the permission that Outbound does.
- **The screen:** `agent/outbound-series.tsx`. Its undo history (`agent/canvas-history.ts`) is shared with the workflow builder.

## Privacy

- The reasons kept for each step never hold a person's own values.
- Series are in a person's data export (`series`), and erasing someone deletes their places and steps.
- When a visitor is merged into a user, their place goes with them. If both were in the same series, the user's place stays. Undoing the merge doesn't split it again.

## Good to know

- Attributes changing isn't an event. "Stops matching" and "until the rules are true" are looked at every five minutes, so someone can stay up to five minutes too long. The goal and events act at once.
- Entering, waits and emails are done by the minute's sweep, so each can be up to a minute late.
- If one person can't go on because of an error, nobody else is held up. They're tried again after ten minutes, and the error is logged as a fingerprint.
- A series' numbers cover all its versions. The canvas shows the draft's blocks, and Results says how many people are at a block that's since been removed.
- A workspace restored from a copy gets its series back as they were at that moment, live ones included, as other outbound messages are. Pause them first if they shouldn't go on.

## Trying it locally

Run `npm run dev:relay`, then:
1. In Outbound › Series, open "Welcome to Pro". Ada is in its wait, Grace left at the goal, and Linus is in the control group. Press **People**, then a name.
2. Open "Win back quiet accounts" (a draft with a split), or make your own: press **+** beside "They start at".
3. Set one live for "Pro users" with a banner first, then open the demo page as Ada (`/?user=ada-demo`).

## Checks

- **`tests/series.test.ts`:** what stops a series going live, reading what's sent, and the layout.
- **`tests/outbound-series.test.ts`:** off by default; a whole way through with why; versions; the goal, and no longer matching; an event starting it; waits, a split, a message never seen, one not subscribed to, the cap, a tour and an email; repeats; pausing and resuming; the control group; merges, the export and erasure; one person's error; another workspace refused; the rollback.
- **`tests/postgres/outbound-series.test.ts`:** sweeps, page views and goal events at the same moment for 30 people. Each enters once, takes each step once and gets each message once.
- **`tests/browser/outbound-series.spec.ts`:** one built on the canvas and set live, and Ada going through it; the seeded one's people and reasons; pausing; what stops a draft; a change made elsewhere; a list that can't load.
