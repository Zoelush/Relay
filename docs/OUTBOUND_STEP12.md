# Phase 13, step O7b: checklists

Branch `phase-13/o7b-checklists`. Plan: `docs/OUTBOUND_PLAN.md` (O7, decisions of 24 December 2026). Behind `outbound_checklist_v1`, with `outbound_v1` and `segments_v1`. It is off by default, and on for the local relay. Migration `0139_outbound_checklists`.

## What it does

**A tenth type of message, the checklist** (Outbound › New message › Checklist): a title, an optional introduction, and 1 to 10 tasks in order. Each task has:
- **What to do,** and an optional explanation.
- **What completes it:** an event from the site, or "Mark as done" for a task with no event.
- **A button (optional):** a page of the site (`/settings`), another https address, or a help article, which opens inside the messenger.

**Where people see it:** a card on the messenger's Home, with a progress bar and the next task. Pressing it opens the whole list, with the first task to do unfolded. It never opens by itself, and never badges the launcher.

**Tasks done:**
- An event ticks its task at once, and events from before the person had the checklist count too.
- A task done stays done, even if a later version moves or rewords it. A person can't tick a task that has an event.
- With every task done, the checklist is finished: it says so, and leaves Home a week later. Someone who has finished stays finished if tasks are added later.

**Who gets one:** whoever its audience matches when they open the messenger, while it's live.
- **They keep it** until they hide it or finish, even if they no longer match. It's always the latest version.
- **Hiding it** is allowed before it's done unless the editor says otherwise. A hidden one doesn't come back.
- **Subscriptions apply,** as for a tooltip: opting out takes it away, and opting in brings it back.
- **Limits don't:** no caps, no quiet hours, and it doesn't use up anyone's cap. It isn't metered, and Reports' outbound figures leave it out.
- A goal and a control group work as for other messages.
- **Three on Home at most.** The ones a person already has come first. A fourth waits, unrecorded, until there's room.
- What a visitor did is theirs once they sign in.

**On its page:** how many people got it, opened it, did a task or more, finished, and hid it unfinished; and for each task, how many have done it and how many stopped there (haven't finished, and it's their first task to do). "Who it reached" shows each person's tasks done.

**Not in this step:** images or video, A/B tests, and tasks that start a product tour (O8).

## How it works

**Migration `0139_outbound_checklists`** (additive): the type check allows `checklist`; `outbound_entries.finished_at`; and `outbound_checklist_tasks`, one row for each person and task done, with how (`event` or `marked`) and when.

**The rollback** (`db/rollback/0139_outbound_checklists.sql`) pauses live checklists. Entries and progress stay. The earlier code counts the entries against caps, so other messages can wait up to the caps' days longer. None goes out sooner.

**Code:**
- **`lib/outbound.ts`:** `ChecklistTask`, `checklistProblems`, `isSitePath`, and `isOpened` (tooltips and checklists: what people open themselves).
- **`server/outbound-checklists.ts`:**
  - `checklistsFor`: whose Home has which, each entered through `admit`.
  - `checklistAction`: opened, done or hide.
  - `checklistEvent`: called as an event is recorded.
  - `checklistStats`, `checklistProgress`, and the editor's choices and checks (its events are tracked, its articles published).
- **Route:** `POST /v1/messenger/checklists` lists the session's own person's checklists, after an action if there is one. Another person's or another workspace's is not found.
- **An article a person can't read** (unpublished since, or for signed-in customers) has no button for them.
- **The messenger:** `messenger/checklists.tsx`. It asks again when the messenger opens, when the person comes back to the tab, and when the site tracks an event with `Relay("track")`. An event sent through the API shows the next time it asks.
- **A page of the site opens in the same tab:** the frame can't move the page, so it asks the loader, which only goes to the page's own origin.
- **The editor:** `agent/outbound-checklist.tsx`.
- **People's data:** progress is in a person's data export, and is deleted when they're erased.
- **Local relay seed (`exampleChecklists`):** "Checklist: get started" (live, for signed-in users) and a draft, "Checklist: Pro features".

## Trying it locally

Run `npm run dev:relay`, then:
1. Visit `/?user=grace-demo` and open the messenger. "Get started with Acme" has one of three done: Grace exported a report before.
2. Read the guide, and mark that task as done.
3. Visit `/?user=jo`, open the checklist, and run `Relay("track", { name: "exported report" })` in the browser's console: the first task is ticked.
4. In Outbound, open "Checklist: get started" to see who got how far.

## Checks

- **`tests/outbound-checklists.test.ts`:**
  - **The rules:** every check in words, and which addresses a button can open.
  - **Through the API and the messenger's routes:** off by default; events and articles checked; past and new events; marked by hand; finishing, hiding and leaving Home; a new version; out of the audience; opting out and in; no caps either way; other people and another workspace refused; a visitor who signs in; three on Home; a pause; the numbers; the control group; the data export; erasure; the rollback.
- **`tests/reports.test.ts`:** a checklist isn't counted as a message sent.
- **`tests/browser/outbound-checklists.spec.ts`:** by keyboard and on a phone; an article read inside the messenger; finished, and still so on the next visit; an event while it's open; a page of the site; written and set live in the editor; outside the audience; a task taken off while it's open; hidden; paused.
