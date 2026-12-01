# Finishing phase 01, P4c: tags on articles and outbound messages

Branch `feature/people-content-tags`. Plan: `docs/PEOPLE_PLAN.md` (decisions 20 and 28 to 31).
Migration `0115_content_tags.sql`. With this step, phase 01's plan is complete.

## What changed

Articles and outbound messages now take tags from the workspace's one set of tags, the same tags
as conversations, people and companies.

- **What takes tags** (decision 28): articles and internal articles (`article_tags`) and outbound
  chats and banners (`outbound_message_tags`). Snippets, files and synced pages don't; a request to
  tag one is refused: *"Only articles and internal articles take tags."*
- **A tag belongs to the item, not a version** (decision 30): it applies at once.
  - It isn't drafted or published, and adding one makes no revision.
  - Publishing an article or saving an outbound draft leaves its tags alone.
  - Tags organise; customers never see them.
- **Where they're added** (decision 29):
  - The article editor (a *Tags* section, for `knowledge.manage`) and the Outbound editor (for
    `workspace.manage`, as Outbound is). Both use the people tag picker, given the editor's
    choices, through the agent route `content-tags`.
  - The API: `POST /articles/{id}/tags` and `DELETE /articles/{id}/tags/{tag_id}` (`knowledge.manage`).
  - The API reads `tags` on articles and on outbound messages; the outbound API stays read-only.
- **As elsewhere:** an archived tag stays where it is and can be taken off, but isn't put on again,
  and the pickers leave it out. Who added each tag is kept (`created_by`, and the API or a teammate
  in `source` for articles).
- **One writer:** `server/content-tags.ts`; a test fails on another. The SQL that the API's selects
  build from is in `server/people-sql.ts` (`articleTagsJson`, `outboundTagsJson`), which stays free
  of imports.
- **Registries:**
  - The test workspace copies an article's tags with its knowledge, but not outbound messages' tags,
    since outbound isn't copied.
  - Neither table holds anyone's data, so erasure lists both under `NO_PERSONAL_DATA`.
  - Tagging isn't audited, as tags on people aren't.
- **Not in this step:** filtering the Knowledge and Outbound lists by tag, per-type counts in
  Settings › Tags, webhooks, and (decision 31) tags on Zoe's answers and hiding tags for yourself.

## Rollback

`db/rollback/0115_content_tags.sql` drops both tables. The tags on articles and messages go; the
tags themselves stay.

## Checks

- **`tests/content-tags.test.ts`:**
  - Articles and internal articles tagged; a snippet refused, with no tags or choices in its editor
    read.
  - Publishing and a later tag leave no new revision.
  - Archived tags shown, taken off and never put on again; unknown tags and kinds refused.
  - The API reading, tagging and untagging an article (recorded as the API's), refusing an archived
    tag and a snippet, and listing tags.
  - An outbound message tagged, its draft saved without touching them, and tags shown in the API.
  - A knowledge manager tags articles but not outbound messages; who added it is kept.
  - Another workspace; one writer; the rollback.
- **`tests/isolation-people.test.ts`:** `tagArticle`, `untagArticle` and both `content-tags` routes join
  the phase 01 sweep. A's tagged article and message are untouched from workspace b.
- **`tests/browser/content-tags.spec.ts`:**
  - The seeded article tagged Refund in its editor (Legacy, archived, isn't offered); the API reads
    it and refuses Legacy in words.
  - The snippet shows no tags.
  - The *Maintenance tonight* banner tagged VIP, still a draft, and kept after a reload.
- **Updated:** the route-policy table, the test-copy and erasure registries, and the API reference
  and SDKs.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

Phase 01's plan is complete. Left for after it: tag filters and per-type counts, tags on Zoe's
answers, hiding tags for yourself (decision 31), and a picker for teammate attributes in segment
rules (P4b2).
