# Help articles about Relay, for demos

Thirty illustrated articles explaining how to use Relay, published in the local demo
workspace's **Relay Help** center. They give a demo something real to show: a help center
with collections, search and article pages, the same articles in Knowledge, and Zoe answering
from them in the Playground and the messenger. Everything runs on your own computer, with no
hosting.

## Seeing them

```
npm run dev:relay
```

Then open:

| Where | Address (default ports) |
|---|---|
| The public help center | `http://127.0.0.1:8788/help/demo/relay-help/en` |
| Knowledge › Content, and Knowledge › Help centers | `http://127.0.0.1:8789/agent`, then **Knowledge** in the strip |
| Zoe answering from them | **Zoe › Playground**, or the messenger on `http://127.0.0.1:8789/` |

`RELAY_LOCAL_HELP_ARTICLES=false` leaves them out. Tests never get them unless they ask
(`startLocalRelay({ helpArticles: true })`).

## The articles

| Collection | Articles |
|---|---|
| Getting started (the dev command's own collection) | A tour of Relay · Your profile, notifications and theme |
| The inbox | Replying, internal notes and @mentions · Assign, snooze, close and prioritise · Views, team inboxes and bulk actions · Saving replies as macros |
| Tickets and service levels | Tickets and ticket types · Teams, assignment and workload · Office hours and SLAs |
| Automation and AI | Zoe, your AI agent · Building a workflow · Using your own AI provider · The agent copilot (phase 10 K4) |
| Knowledge and channels | Writing articles and running your help center · Setting up the messenger |
| Your workspace and security (L4c2a) | Signing in, two-factor and your devices · Teammates, roles and permissions · Your workspace and its brands · Moving from Intercom · Security: two-factor, single sign-on, sessions and the audit log · Privacy: data requests, retention and redaction · Your plan, seats, usage and invoices |
| Channels (L4c2b) | Email: your inbound address, sending domain and suppressions · WhatsApp, SMS, Instagram, Facebook, Slack and Discord · Phone calls |
| People, outbound and reports (L4c2b) | People, companies and their data · Outbound messages, events and subscriptions · Reports and the live dashboard |
| Developers (L4c2b) | The API, webhooks and apps |

Each has two to six illustrations: animated clips with a cursor, click ripples and captions, and
annotated stills with numbered markers that the text refers to. 73 pictures, about 3.8 MB in all, saved
as WebP at 960 pixels wide. Articles link to each other by record, so links survive renames.

Nothing in them needs hosting. Custom domains, real email, WhatsApp and SMS providers, single
sign-on and payments are left out: L4c2b's channel pictures show the dev command's stand-in
connections, and no website is synced and no webhook created while recording. Zoe's answers in the pictures come from the offline stand-in,
and one article says so. Videos from YouTube or Vimeo would need the internet, so the
illustrations are animated images instead.

## How it works

| File | What it does |
|---|---|
| `scripts/help-articles/articles.ts` | The articles and collections, written with a small kit (`doc.ts`): blocks as calls, inline text with light Markdown, images by scene name, links by article key. |
| `scripts/help-articles/articles-workspace.ts` | L4c2a's eight articles about running a workspace, appended to `ARTICLES` so the earlier ones keep their ids. |
| `scripts/help-articles/seed.ts` | `seedHelpArticles`: resolves images to file ids and links to record ids, checks each document as publishing would (`normalizeDoc(…, { article: true })`), and seeds it. |
| `scripts/help-articles/scenes.ts` | One scene per picture: what to click and type, in Playwright. |
| `scripts/help-articles/articles-channels.ts` | L4c2b's eight about channels, knowledge sources, people, outbound, reports and developers, appended after L4c2a's. |
| `scripts/help-articles/scenes-channels.ts` | Their scenes, appended to `SCENES`; forms that would reach outside (a website sync, a webhook) are filled but never submitted. |
| `scripts/help-articles/articles-copilot.ts` | Phase 10 K4's article about the agent copilot, appended after L4c2b's. |
| `scripts/help-articles/scenes-copilot.ts` | Its scenes, recorded with the capture relay's stand-in copilot; a suggestion or summary is shown, never sent or added. |
| `scripts/help-articles/scenes-workspace.ts` | Their scenes, appended to `SCENES`. A scene that needs earlier state (a password, the Intercom connection) makes it when it's missing, so each records alone. Nothing reaches a provider: the import reads the local Intercom stand-in, and the AI provider form is never saved. |
| `scripts/help-articles/studio.ts` | Records a scene: cursor, ripples, captions, markers; frames into an animated WebP, or one still. |
| `scripts/help-articles/capture.ts` | Runs scenes against a fresh in-memory relay and writes `media/<scene>.webp`. |
| `scripts/help-articles/media/` | The pictures, committed. |

The seed runs for the `demo` workspace on every start of the local relay, before the knowledge
index is rebuilt:

- **Rows are added once** with fixed ids (articles `…0000000b00nn`, images `…0000000ennii`, new
  collections `…0000000c02nn`), each with `ON CONFLICT DO NOTHING`. A restart never duplicates
  anything, and never undoes a teammate's edit, move or removal.
- **Picture bytes go back every start.** Local uploads are kept in memory, so the seed puts each
  picture back in storage under `demo/knowledge/help-articles/<scene>/clean`. Each use of a picture
  is its own `article_image` file row, and they share that storage key.
- The new collections come after the dev command's own, in the order of `COLLECTIONS` (L4c2a's
  *Your workspace and security*, then L4c2b's *Channels*, *People, outbound and reports* and
  *Developers*); *Getting started* reuses the existing collection.

## Changing them

- **Text:** edit `articles.ts`. A workspace that already has an article keeps its copy, so
  delete `work/local-relay` (or use a fresh `RELAY_LOCAL_DIRECTORY`) to see the new text.
- **A new article's pictures:** the capture's own relay seeds the articles, which needs every picture
  to exist, so put a placeholder WebP at `media/<scene>.webp` for each new scene before its first
  recording.
- **Pictures:** `npm run help:capture` re-records every scene (it builds the bundles first);
  `npm run help:capture -- office-hours sla-policy` re-records only those. Each run starts its own
  relay on ports 8980 to 8982 with the dev command's examples and the articles, in a 1280×800
  light-theme browser fixed to UTC and en-GB, so the pictures never show the recording computer's
  timezone. `HELP_CAPTURE_ORIGIN` and `HELP_CAPTURE_API` reuse a relay that's already running,
  which is faster while you write a scene. A failed scene leaves `<scene>.failed.png` beside the
  scripts.
- **The demo site** in the messenger pictures is the dev command's deliberately unfriendly host
  page, restyled for the picture only (its stylesheet set aside, a plain page drawn with a
  constructed stylesheet because its content security policy refuses inline styles). The
  messenger itself is untouched.

`tests/help-articles.test.ts` checks that every document is valid and illustrated, every picture
exists, is a WebP within the 5 MB article-image limit and is used, every link resolves, and the
seed adds its rows once and only to `demo`. `tests/browser/help-articles.spec.ts` browses the help
center, follows a link, searches, opens an article in Knowledge, and restarts a persisted relay to
check that an edit is kept and the pictures still load.

## Found on the way

The **New view** dialog opened behind the inbox menu, so it couldn't be used while the menu was
showing. Dialog backdrops now sit above the side menus (`agent/inbox.css`, `.pg-modal-backdrop`
z-index 20 → 50), with the mention list above them (`.pg-mention-popup` 40 → 55).

L4c2b found two styling faults while recording. Knowledge's **Websites**, **AI index** and
**Content health** pages drew as a narrow drawer at the right. Their layout class, `.pg-help`, had
lost its rule in the help center's rebuild, and L3b's Help panel later took the name for its fixed
drawer. Those pages now have their own classes (`.pg-knowledge-page`, `.pg-knowledge-bar`,
`.pg-knowledge-form`), and the Help panel is `.pg-help-panel`. `tests/browser/help.spec.ts` checks
both. Separately, a `.pg-people-table` placed straight in a page's column (Outbound's list, several
Settings tables) stretched its rows to fill the page. It now keeps its rows' height, which
`tests/browser/outbound-area.spec.ts` checks.
