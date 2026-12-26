# Phase 13, step O4b: Posts in the messenger, and audiences from a CSV

Branch `phase-13/o4b-posts`. Plan: `docs/OUTBOUND_PLAN.md` (O4b, decisions of 21 December 2026). Behind `outbound_post_v1`, with `outbound_v1` and `segments_v1`. It is off by default, and on for the local relay. Migration `0132_outbound_posts`.

## What it does

**A fourth type of message, the post** (`#outbound`, "New message", type Post):
- **Content:** a title (120 characters), who it's from (a teammate), and the body in the composer. The body takes the same placeholders and fallbacks as an email. It holds text and links but no images; an image is refused as it is in an email.
- **Audience and delivery** work as for chats and banners: a segment, rules, page rules (send-time rules), every delivery mode, re-entry, caps, quiet hours and an in-app subscription type.
- **Links** follow the workspace's link policy, checked at save. A placeholder naming an attribute that no longer exists is refused at publish.

**In the messenger.** When a person's page asks what's due (a visitor's too, as for chats), a post that's due goes through `admit` and the messenger opens on it:
- **What's shown:** the sender's name, the title and the body, personalised for them, with a reply box and Dismiss.
- **Limits:** at most one post per page view, and none while a chat is opening.
- **Counting:** a post is seen when it first opens.
- **Once closed,** it stays as a card at the top of Home until they dismiss it or it stops being live. It is never opened again by itself, and it is counted once.

**Replies.** The first reply makes a conversation in the inbox:
- **Start:** the post is its first part, from its sender and personalised, followed by the reply.
- **Status:** the conversation is reopened like a reply to a chat, and the entry is marked replied.
- **Later replies** join the same conversation. After the first reply, the Home card opens that conversation.

**Numbers:**
- **For posts:** sent, seen, replied, clicked and dismissed, then the control group, not subscribed and waiting, and the goal against the holdout.
- **Who it reached** shows replied and clicked.
- **Clicks:** a click on one of the post's links is recorded once.

**Audiences from a CSV, for every type** (the Audience section, "Upload a list"):
- **The file:** a CSV of 2 MB and 20,000 rows at most. It needs a header row with an `email` or `user_id` column; header case doesn't matter, and other columns are ignored.
  - **Formats:** commas, or semicolons or tabs as some spreadsheets save them; quoted fields; any line ending; a byte-order mark.
  - **Errors:** a quote left open is refused, naming the line where it opened.
- **Matching** is to people already in Relay and never creates anyone. Each row is matched by its verified email, then any email, then its user id.
- **Rows that matched nobody** are offered straight after the upload ("Download them", `not-matched.csv`) and are never stored.
- **The audience is the list AND the segment AND the rules.** The live size counts all three.
- **A list belongs to one message and is never edited.** Uploading again makes a new list in the draft, so a live version keeps the list it was published with until the next publish.
- **Removing:** "Remove the list" takes it out of the draft.
- **Borrowing is refused:** naming another message's list stops a message going live.
- **Merges are followed:** someone merged into a listed person, or a listed person merged into someone else, counts as the survivor.
- **Erasure:** an erased person leaves every list.

## How it works

**Migration `0132_outbound_posts`** (additive):
- `outbound_messages`: the type check allows `post`.
- `outbound_lists`: one row per upload, with its message, file name, row count, how many matched, and who uploaded it.
- `outbound_list_members`: one row per list and contact.
- Both tables are under row-level security. The flag `outbound_post_v1` is off.
- **The rollback** (`db/rollback/0132_outbound_posts.sql`) is needed because the earlier code has no post type and doesn't read `audience.listId`. It:
  - pauses live posts, and live messages whose live version names a list;
  - suppresses their pending entries, with the reason "Posts and lists were rolled back.".
  - Lists and rows stay.

**Code:**
- **`server/outbound-posts.ts`** (new):
  - `postsOn`.
  - `duePost`: the in-app delivery through `admit`, with no conversation until a reply.
  - `postsFor`: the Home cards, personalised.
  - `postReply`: the conversation started with the post, then the reply through the one reply command.
  - `uploadList` and `listOf`: matching rows, storing members, setting the draft's `listId`.
- **`server/outbound.ts`:**
  - The post type in `create`, `problemsHere`, the link check at save, and the choices (`posts`).
  - The list in `inAudience` (one family-aware lookup) and `audienceWhere` (the members and whoever they were merged into, computed once), so both meanings stay the same.
  - `prepare` and `tries` are exported.
- **`server/email-campaign.ts`:** `valuesFor` is exported, and `placeholderProblems` is shared by emails and posts.
- **`lib/outbound.ts`:** the post's content (`title`) and checks (`postProblems`, the body checks shared with emails), and `audience.listId`.
- **`lib/csv.ts`** (new): `parseCsv`, `headerKey` and `csvCell`.
- **Routes:**
  - `POST /v1/agent/outbound-list` (managers). Its body limit is 4.5 MB (`LIST_BODY_LIMIT`), since a 2 MB CSV's JSON string can double; the 2 MB limit is checked on the CSV itself.
  - `GET /v1/messenger/posts` and `POST /v1/messenger/post-reply`.
  - `/v1/messenger/due` returns `posts`.
  - `/v1/messenger/outbound` records a post's clicks and dismissal, as for banners.
- **Loader:** `public/messenger/loader.js` opens the messenger on `{ post }` the way it does on a chat's conversation. It is 6,055 bytes gzip, against a budget under 15,000.
- **Messenger** (`messenger/frame.tsx`):
  - The post view, the Home cards, and replies.
  - Strings `postDismiss`, `posts` and `postFrom` in all eight languages; the others are reused.
- **UI** (`agent/outbound.tsx`):
  - The post's content in `EmailContent` (`kind="post"`).
  - `AudienceList` (upload, replace, remove, download the unmatched rows).
  - The post's numbers and the type filter.
- **Catalogs:**
  - Test copies: `outbound_lists` and `outbound_list_members` aren't copied (they're what happened).
  - Erasure: `outbound_list_members` is erased by contact; `outbound_lists` is configuration, holding only counts and a file name.
- **Local relay seed:** a "Beta: shared reports" post draft (from the owner, with a placeholder and a link) to the list "beta-testers.csv" (Ada and Grace; its third row matched nobody).

## Trying it locally

Run `npm run dev:relay`, then:
1. Open Outbound, filter to Posts, and open "Beta: shared reports". Upload a CSV (for example `email` then `grace@example.com`) to replace its list, and choose "Set live".
2. Visit the demo site as Grace (`/?user=grace-demo`): the messenger opens on the post. Reply, and the conversation in the inbox starts with the post.
3. Reload and open the messenger: the post is a card at the top of Home until you dismiss it.

## Checks

- **`tests/outbound-posts.test.ts`:**
  - **The CSV reader:**
    - commas, semicolons, tabs, CR, LF and CRLF;
    - quotes and line breaks in a field;
    - the byte-order mark and blank lines;
    - an open quote named by its line;
    - header keys and cells.
  - **A post's checks:** title, sender, body, fallbacks, images, page rules and a malformed list id.
  - **Through the API:**
    - Off by default.
    - The list's matching: verified email before an unverified one, any case, user id; nobody created; the unmatched rows returned and not stored.
    - The refusals in words: no column, no rows, an empty file, an open quote, 20,001 rows, a missing message, a non-manager.
    - A 150 KB upload passes the body limit.
    - The live size with the list, segment and rules.
  - **In the messenger:**
    - A post admitted once, seen, personalised, and not for someone off the list.
    - A merge followed.
    - A reply that makes the conversation: the post first, from its sender, then the reply; the conversation open; a second reply joins it; the Home card goes to it.
    - Dismissal.
    - The numbers.
  - **Lists:**
    - Replacing a list (the live version keeps its own until published).
    - Another message's list refused.
    - Another workspace refused.
    - The rollback.
- **`tests/browser/outbound-posts.spec.ts`** (ports 9342 and 9343):
  - **Happy path:**
    1. A manager opens the seeded draft, replaces its list (one row matched nobody, and downloads it), and sets it live.
    2. Grace's visit opens the messenger on the post with her name in it. Her reply opens the conversation, which the team sees after the post.
    3. On her next visit the post isn't opened again but is a card on Home, which she dismisses.
    4. The numbers show replied and dismissed.
  - **Failure path:**
    - A CSV without an email or user_id column is refused in words, and the list stays as it was.
    - A post without a title lists it and can't be published.
    - Ada, who isn't on the live list, gets no post.
- **Elsewhere:** the route policy fixture, and the test-copy and erasure catalogs.

## Not included

- **Images in posts, reactions and a news space (O6), creating contacts from a list, and lists shared between messages,** as planned.
- **Posts in Reports:** the reply rate there still counts chats only. A post's numbers are in its own page, and the projection carries its entries as for any type.
- **Point 8, the lead token** (`docs/OUTBOUND_STEP4.md`): now O4d, `docs/OUTBOUND_STEP17.md`.
