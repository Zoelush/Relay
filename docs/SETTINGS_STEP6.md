# Settings step 6: Assignments › General

Step 2 of Settings › Inbox (`docs/SETTINGS_PLAN.md`, "Settings › Inbox, after Intercom"). Intercom's
Assignments page opens on a **General** tab. This step adds that tab, with three of its sections and the
rules behind them. Migration 0126 adds them behind `assignments_general_v1`, which is off by default.
The local relay turns it on.

## What it holds

One row per workspace in `assignment_settings`:

| Setting | Column | Default (today's behaviour) |
|---|---|---|
| Default assignee: a team inbox or a teammate | `default_team_id`, `default_teammate_id` (at most one) | none |
| Self-assign by replying | `assign_on_reply` | off (keep it unassigned or with its team inbox) |
| Teammate presence | `show_presence` | on |

While the flag is off, `assignmentSettings` returns those defaults whatever is stored, so nothing changes.
A workspace manager edits the row (`POST /v1/agent/assignment-settings`, idempotent), and anyone can read it.
Its changes are in the audit log (migration 0081's trigger, `TABLE_ACTIONS`). A test workspace copies it
(teams and teammates are copied too), and erasure treats it as configuration.

## The rules

**Default assignee.** A new inbound conversation that nothing else takes goes to the default:
- If the default is a team inbox, the conversation joins it and the team's routing assigns it.
- If the default is a teammate, it's assigned to them.

"New" means it has never been assigned. "Inbound" means a customer started it, so replies to
outbound messages, tickets and imported conversations don't count. Something else takes it when:
- **A workflow is running or about to start for it.** Workflows go first, as Intercom's do. When the run
  ends without assigning it, the default applies.
- **Zoe is answering it.** Zoe's handover sends it to her handover team. If she has none, the default
  applies at the handover.

The check runs in a job, `assignment.default` (interactive lane). The first customer message queues it in
the same transaction, and a workflow run's end queues it again. The job looks again before writing, so a
conversation assigned in the meantime is left alone. The change is an `assignment_change` part by the system
actor `default-assignee`, then `afterChange`, the same as any routing.

**Self-assign by replying.** When the setting is on, a teammate's reply to an unassigned conversation, or
to one that's only with a team inbox, assigns it to them. The team inbox stays. This is the same
`assignment_change` and "joined" event that assigning by hand writes, in the reply's own transaction.
Notes never assign, and neither do workflow or Zoe messages, nor imported replies.

**Teammate presence.** When it's off, the inbox doesn't show who else is viewing or replying. The
snapshot's `presence` capability carries the setting. The live signals are unchanged. They were
teammate-only already (`fanOutSignal`), and this is a display preference, not a protection.

## Not in this step

- **Away mode:** away reasons, automatic away, and reassigning on unsnooze when the assignee is at
  capacity or away. This is the next step if wanted. Relay already has Away and "Away and reassigning".
- **Assigning to Zoe from a workflow.** Zoe takes unassigned messenger conversations by herself. The General
  tab says so and links to Workflows.
- **Customizations › Composer.** That's step 3 of the Inbox plan.

## Tests

- `tests/assignment-settings.test.ts` covers:
  - The flag hides the settings and their effects.
  - Saves are validated, idempotent and for managers only.
  - Another workspace's settings can't be read or changed.
  - The default assignee goes to a team (routed) and to a teammate.
  - It waits for a running workflow and applies when the run ends.
  - It stays out of Zoe's way and applies at a handover with no team.
  - A reply self-assigns, but a note doesn't.
  - Presence reaches the snapshot.
- Browser tests:
  - Happy path, `tests/browser/settings-helpdesk.spec.ts`: set a default team inbox and self-assign on
    General, then a new messenger conversation lands in that team.
  - Failure path: a save without a choice is refused, and the page says why.
