# Phase 13, step O9b: series and segments in workflows

Branch `phase-13/o9b-workflow-links`. Plan: `docs/OUTBOUND_PLAN.md` (O9, decisions of 25 December 2026). Behind `outbound_workflows_v1`, with `workflows_v1`, `outbound_v1` and `segments_v1`. It is off by default, and on for the local relay. Migration `0143_outbound_workflows`.

## What it does

**Two new triggers:** someone joins a segment, and someone leaves one.
- Joining or leaving is noticed within about five minutes.
- Only real changes count. People already in the segment when the workflow goes live don't set it off. Nor does editing the segment's rules, an import, or a merge.

**Starting a conversation.** A page visit or a segment change may find someone with no open conversation. The trigger panel's **If they have no open conversation** says what happens then:
- **Don't run** (as before).
- **Start one with its first message.** This counts as an outbound message, of the subscription you choose. It's allowed only when the first thing the workflow does is a message or a question to them.
  - The conversation stays closed until they reply, as with outbound chats. The messenger opens on it.
  - Unsubscribes, quiet hours (can be turned off for the workflow) and the message limits apply. If they stop it, the workflow doesn't start, and nothing is kept for later. The run log says who it was for and why.
  - Each person gets it once, or again after 1 to 365 days. Having had it in a conversation of their own counts too.
  - If several workflows could start one, the first in priority order does, and for five minutes no other does (the log says so).
- **Until they answer,** what the workflow says later is outbound too. Messages within five minutes of the last one count as part of it. After that, each is checked again, and if it can't be sent the log says "not sent" and the workflow goes on. It sends no emails and doesn't reopen the conversation meanwhile.

**A new step, "Start a series".** The series keeps its own rules: it must be live, the person must match who it's for, and they mustn't have been through it (unless it allows repeats). Otherwise the workflow goes on, and the log says why.

**A new way into a series,** "Only when a workflow starts it, if they match". Any live series may be started by a workflow; this kind is started by nothing else.

## How it works

**Migration `0143_outbound_workflows`** (additive):
- `outbound_messages.workflow_id`: the message a workflow owns.
- `workflow_runs.contact_id`: who a run that didn't start was for.
- `workflows.watch_segment`: the segment a live workflow is watching.
- `segment_watches` and `segment_watch_members`: who was in each watched segment at the last look, and the rules they were judged by.
- The audit triggers leave out this bookkeeping. Publishing the workflow is what's recorded.

**The rollback** (`db/rollback/0143_outbound_workflows.sql`) pauses workflows that use the new parts and series that only a workflow starts, ends those workflows' waiting runs, and archives the workflows' messages. The tables and columns stay.

**Code:**
- **`server/workflow-openings.ts`:** everything here that isn't the engine's.
  - `startForPerson` starts a conversation. Each workflow that does owns one `outbound_messages` row (delivery mode `workflow`), so **it still goes through `admit`**. Outbound's lists, the public API and the site builder leave that row out, as they do a series'.
  - `mayStillSay` decides whether it may say more before they answer.
  - `watchSegments` compares who is in each watched segment with who was, in the timed job, at the workspace's pace.
- **`server/workflow-engine.ts`:** a `workflow.start` job may name a person instead of a conversation. The conversation is made first and its run is left waiting, due now, so one cut short is picked up again.
- **`server/workflow-triggers.ts`:** page visits are now reported with `/v1/messenger/due`, so the first page counts too. When a workflow may start a conversation, the answer says `again` and the loader asks again after two seconds, and once more four seconds later if nothing had come, to open on it.
- **`startSeries`** in `server/outbound-series.ts` is the step.
- No new routes. The run log's route gives `person` for a run with no conversation.

## Privacy

- `segment_watch_members` and `workflow_runs.contact_id` go when a person is erased.
- A merge moves the visitor's place in a watched segment to the person they became.
- Neither watch table is copied to a test workspace.

## Good to know

- **Quiet hours are 21:00 to 08:00 unless changed.** Someone who joins a segment then isn't told in the morning: the workflow doesn't start for them. Turn off "Respect quiet hours" on the trigger if they should be told anyway.
- Someone who has never opened the messenger has nowhere to be shown a conversation. The log says so.
- The first look after a workflow goes live, or after more than a day without looking, only takes note of who's there.
- At most 500 people a minute are started for each segment, or fewer if the workspace's pace is lower. The rest follow in the next minutes.
- "Event received" as a trigger is still to come (phase 14).

## Trying it locally

Run `npm run dev:relay`, then:
1. In Workflows, open "Example: offer help on the Reports page" and publish it. Open the demo site's Reports page as Ada (`/reports?user=ada-demo`). The messenger opens with its message.
2. Open "Example: welcome new Pro users". It greets whoever joins "Pro users" and starts the series "Welcome to Pro".
3. Look at Workflows › Run log for who got what, and why others didn't.

## Checks

- **`tests/outbound-workflows.test.ts`:** off by default and what publishing refuses; a page visit starting a conversation, once each, by the subscription, the cap and quiet hours; what may be said before they answer; repeats; priority; joining and leaving, an edit, a pause, an import and a merge; starting a series and why not; erasure; another workspace refused; the rollback.
- **`tests/postgres/outbound-workflows.test.ts`:** four page visits at the same moment for each of 20 people. Each gets one conversation, once.
- **`tests/browser/outbound-workflows.spec.ts`:** one built on the canvas, Ada's page visit and reply, a segment joined; what stops one being published, someone unsubscribed, and everything hidden when it's off.
