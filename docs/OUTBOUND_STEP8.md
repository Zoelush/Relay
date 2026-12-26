# Phase 13, step O6a: news items

Branch `phase-13/o6a-news`. Plan: `docs/OUTBOUND_PLAN.md` (O6a, decisions of 23 December 2026). Behind `outbound_news_v1`, with `outbound_v1`. It is off by default, and on for the local relay. Migration `0135_outbound_news`.

O6 was split in two (decided): **O6a, news** (this step) and **O6b, surveys**, planned before it starts.

## What it does

**A seventh type of message, the news item** (Outbound › New message › News item):
- **What it holds:** a title (120 characters), who it's from (a teammate), and a body in the same composer as posts and emails, with formatting, links, and placeholders with fallbacks. No images yet (decided: text and links, with reactions).
- **"Notify the audience"** (off by default) also notifies the audience, below.
- **Checked in words:**
  - "Write the news item's title (120 characters at most).", "Write the news item.", "Choose who it's from.", and each placeholder's fallback, as for posts.
  - "News items can't hold images yet: link to them instead."
  - "News items are not enabled for this workspace." while the flag is off.

**Reading it** (decided: its own News space):
- **The messenger gets a News tab after Home** once the person has at least one item to read. An empty News tab is never shown.
- **News lists every live item the audience matches,** newest first: the title, the start of the text, who it's from and when it was published. That's when people could first read it: its first version's time, or its start time if that's later.
- **Opening one shows it in full, personalised,** with its reactions underneath.
- **Reading is asked for, not sent.** So it needs no subscription and counts against no cap, and someone who opted out of the item's subscription type can still read it. Each person's read is recorded once.
- **An item stays in News until it's paused, archived or past its stop time.** Editing a live item makes a new version, and News always shows the live one.

**Notifying** (decided: an unread badge and a Home card; the messenger doesn't open by itself):
- When the messenger asks what's due, a notified item goes through `admit` like any in-app message: its subscription type, the caps, quiet hours, once per person. Nobody is notified of an item they've already read.
- Admitted, it's **unread**. The News tab shows how many unread items the person has ("News, 1 unread" to a screen reader), and the launcher's badge adds them to unread conversations. Its label says so: "Open support, 1 unread news".
- **Unread items sit at the top of Home** (three at most) until opened. Without unread items, Home shows the newest item. "See all news" opens News.
- Opening the item marks its entry seen, and the count drops on the tab and the launcher.
- **The count is only what News lists for them now.** Someone who leaves an item's audience before reading it has no badge left over, and it's unread again if they come back.
- **While the messenger is open,** a new item shows as soon as the page asks what's due.
- **The badge belongs to the session:** it's cleared on logout or a change of user.

**One person, before and after signing in:** a person is their contact and everyone merged into it. What a visitor read, reacted to or was notified of stays theirs once they sign in. They aren't notified again, they have one reaction, and the numbers count them once.

**Moving around:** opening an item puts the focus on its title. Back returns to where it was opened, Home or News, on its card. An item that can't be loaded says why, with "Try again".

**Reactions** (decided):
- 👍 ❤️ 🎉 😄 or 😮, one per person per item. Choosing another changes it, and choosing the same one takes it back. Reacting also counts as reading.
- Each emoji's count shows on the item.

**What doesn't apply to news,** each refused in words, and left out of the editor:
- Delivery modes: "A news item is shown while it's live: it has no other delivery."
- Page rules: "A news item shows on every page: page rules don't apply."
- Re-entry: "A news item is pushed to each person once."
- A control group, or an A/B test: "A news item can't have a control group: anyone in its audience can open News." and "A news item can't be A/B tested: anyone in its audience can open News." Both would need people kept from the item, and browsing can't keep them away.
- **A goal is allowed:** it's measured on the people who were notified.

**The editor's numbers:** read, reactions by emoji, notified, notified and read, and not notified (not subscribed), with the goal among those notified. "Who it reached" lists who was notified and when they read it. The audience's live size shows as for every type.

## How it works

**Migration `0135_outbound_news`** (additive):
- The `outbound_messages` type check allows `news`.
- **`outbound_news_views`:** one row per person and item, holding when they read it and their reaction (one of the five, or none). It has row-level security like every tenant table.
- The flag `outbound_news_v1` is off.
- **The rollback** (`db/rollback/0135_outbound_news.sql`): the earlier code has no news type. Live items are paused, and their waiting entries are suppressed with the reason "News items were rolled back." Messages, entries and views stay.

**Code:**
- **`lib/outbound.ts`:** `news` in `OutboundType`, `push` in the content, `NEWS_REACTIONS`, `blankDefinition("news")` (ongoing), and `newsProblems`.
- **`server/outbound-news.ts`:**
  - `newsFor`: the News space. It lists live items whose audience the person matches, using `inAudience` (now exported), the same meaning as the live size. What's about the person, the brand and each sender is read once for the whole list.
  - `personOf`: the contact and everyone merged into it. A reaction or read uses the row they already have, if any.
  - `readNews` and `reactToNews`: a 404 for anything the person can't read.
  - `dueNews`: notifying through `admit`, returning `{ pushed, unread }`.
  - `newsStats`: the editor's numbers.
- **`server/outbound.ts`:** the type in the checks (the sender, the flag, placeholders, links), creation, the choices (`news`), and `stats` (`news`: read and reactions).
- **Routes (`server/api.ts`), all on the messenger session's own person and workspace:**
  - `GET /v1/messenger/news`
  - `POST /v1/messenger/news-read` `{ id }`
  - `POST /v1/messenger/news-react` `{ id, reaction }` (null takes a reaction back)
  - `/v1/messenger/due` now also returns `news`.
- **`server/test-copy.ts` and `server/erasure.ts`:** `outbound_news_views` is copied with a test workspace's customers, and an erased person's rows are deleted.
- **`server/data-requests.ts`:** a person's export (`person.json`) lists the items they read and their reactions, as `news`.
- **The messenger (`messenger/frame.tsx`, `frame.css`, `strings*.ts`):**
  - The News tab with its unread count, the list, the item and its reactions, and Home's cards.
  - It posts `news` with the unread count to the loader, and loads News again when the loader posts `news` to it.
  - Strings in all eight languages.
- **The loader (`public/messenger/loader.js`):** the badge adds unread news (from `due`, then from the messenger) to unread conversations, and its label names both. An answer from `due` that's older than the messenger's own count is ignored.
- **The editor (`agent/outbound.tsx`):**
  - The type in the type pickers.
  - The title, body and "Notify the audience" fields.
  - No page rules, delivery, control group or A/B test sections.
  - The numbers, the goal line, and "Read" in "Who it reached".
- **Settings › Messenger is unchanged.** The News tab appears by itself, and placing or hiding it per audience waits until someone asks (a change from the first plan, which had it as a configured space). Without published messenger settings there's no spaces list to add it to.
- **Local relay seed (`exampleNews`):**
  - "News: shared reports": live, for All users, notified, with a goal.
  - "News: a faster inbox": a draft.
  - Both are seeded for `npm run dev:relay` and the O6a spec only, so other specs' caps and counts are unchanged.

**Also fixed here: a renamed workspace.** The full browser suite failed once on `tests/browser/settings.spec.ts`: after a rename in Settings › General, the account menu kept the old name. Nothing told the app, so it changed only when something else reloaded the inbox (the spec usually passed because an earlier reply did). Now the app shows the new name at once and loads the inbox again, so a load already under way can't put the old name back (`renamed` in `components/relay/postgres-inbox.tsx`, also used by the first run). The settings route notifies the workspace, so every open app follows.

**And a conversation the list hasn't loaded.** On a busy machine, `tests/browser/ticket-links.spec.ts` found a new tracker open but titled only "Conversation". The inbox took the title from its loaded list, so anything opened from elsewhere (a tracker just made, a notification, a link) waited for the list, or never got one. Its details are now fetched when it's opened (`missing` in `components/relay/postgres-inbox.tsx`).

**And the workload count.** `tests/browser/workload.spec.ts` found the count a conversation behind. Each change in the workspace asked for it again and dropped the answer still on its way, so on a busy workspace with slow answers it could stay out of date. Any answer newer than the one shown is now used (`agent/workload.tsx`).

**Why long browser runs failed at random.** Each full run failed on a different test that passed alone. 79 specs open extra windows and most never closed them, and all specs share one browser. The pages left open kept retrying servers that had shut down: when one test timed out, the browser held pages from 50 servers and had sent 73,456 requests, 69,743 of them refused. Specs now import `test` from `tests/browser/test.ts`, which closes what each test opened; `tests/browser-setup.test.ts` checks that every spec does. A window that several tests share is opened in `beforeAll`, as in `live-limits.spec.ts`.

The page-load test had its own noise. The local relay's upkeep runs every second and blocks its process for about 0.2 s, because the database runs inside it, so a page loading at that moment looked slow with or without the messenger. The test now holds the upkeep while it measures (`holdUpkeep` in `scripts/local-relay.ts`); its 50 ms limit is unchanged.

## Trying it locally

Run `npm run dev:relay`, then:
1. Visit the site as a signed-in customer (`/?user=grace-demo`). The launcher's badge shows 1, Home shows "Shared reports are here" marked New, and the News tab says it has one unread.
2. Open it. It's personalised ("Hi Grace"), and the counts clear. React with 🎉, then change to 👍.
3. In Outbound, open "News: shared reports". Numbers shows it read once, the reaction and the notification. Open "News: a faster inbox" and choose "Set live": it's in News too, with no badge.
4. Visit as an anonymous visitor (`/`). Visitors aren't in All users, so there's no News tab.

## Checks

- **`tests/outbound-news.test.ts`:**
  - **The checks:** the blank item, the title, sender, `push`, images, and each refusal (delivery, page rules, re-entry, control group, A/B test), with a goal allowed.
  - **Through the API:**
    - Off by default, refused in words, then on.
    - A control group refused at publish.
    - Browsing by audience, before anything is notified. A lead outside the audience sees nothing and gets a 404.
    - Notified once, and unread.
    - An opted-out person never notified (the entry suppressed) but able to read it.
    - Someone who read it first never notified.
    - Reading: personalised, recorded once, the entry seen.
    - Reactions: changed, taken back, a bad one refused, none for someone outside the audience.
    - The editor's numbers.
    - A new version shown, a pause hiding it.
    - The messenger's routes: another workspace's visitor gets nothing and a 404 on read and react, a visitor outside the audience a 404, and `due` returning `news`. An item for everyone is readable and reactable over the routes.
    - Erasure.
    - The rollback.
  - **As people change:**
    - No badge for an item whose audience they've left, and unread again when they're back.
    - The published date and order of an item with a start time or a scheduled version.
    - A visitor who read, reacted and was notified, then signed in as someone who had reacted too: one person, notified once, with one reaction.
    - Their export.
- **`tests/browser/settings.spec.ts`:** a rename shows at once, in the app that made it and in another one open, on a quiet inbox. A load held back from before the rename doesn't undo it.
- **`tests/browser/ticket-links.spec.ts`:** with the list held as it was, a tracker just made and one made elsewhere, opened by its link, show their titles.
- **`tests/browser/workload.spec.ts`:** the count is right though each answer arrives only after the next is asked for.
- **`tests/browser/outbound-news.spec.ts`** (ports 9350 and 9351):
  - **Happy path:** the draft set live. Grace's `due` says one unread, Home's card and the tab's count show it, News lists both items with the notified one marked New, and reading it clears the count and marks the entry seen. Reacting and changing the reaction are recorded. The editor shows read, the reaction, notified and read, and the goal among those notified.
  - **Failure path:** a visitor outside the audience has no News tab. Sam, opted out, gets `due` with nothing unread and a suppressed entry, yet reads the item (personalised). A new item without a title lists what's missing, with no control group or A/B test offered.
  - **While it's open:** the launcher's badge and its label. An item published meanwhile shows. The focus goes to the title, and Back to the card. A slow answer for one item doesn't replace the next. A failed load is tried again. The last item taken down closes News. Logging out clears the badge.

## Not included

- Images and video, news labels and several newsfeeds, comments, and notifying by email.
- Placing or hiding the News tab in Settings › Messenger.
- Surveys: O6b, planned next.
- **Point 8, the lead token** (`docs/OUTBOUND_STEP4.md`): now O4d, `docs/OUTBOUND_STEP17.md`.
