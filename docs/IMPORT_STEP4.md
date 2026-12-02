# Phase 17, I3a: the imported help center and macros

Branch `feature/import-help-center`. Plan: `docs/IMPORT_PLAN.md` (decisions 17 to 20). Behind
`import_v1`, as before.

No migration: help centers, collections, articles, their images, redirects and macros all had
their tables already.

## What changed

Three new stages run after tickets: help centers, articles and macros.

- **Help centers** (decision 18):
  - **Placement.** Each Intercom help center goes on the brand with its name, or else on the
    default brand. A brand that already has a help center keeps it, and Intercom's collections join
    that one; the report says so.
  - **New help centers.** One the importer makes has Intercom's languages and Relay's default look,
    and **is switched off** (`live` false). It serves nothing until the cutover turns it on, which
    is I3b's runbook.
- **Collections:**
  - Read page by page, all of them, in the help-center step.
  - Made parents first: top-level collections become collections, and the next level sections.
  - **Deeper levels.** Relay has only those two levels, so a collection nested deeper joins its
    section, with its articles, and the report lists it.
  - **Languages.** Each collection is named in each of its help center's languages that Intercom
    has a name for, and always in the default language.
  - **Slugs.** Each gets its slug as Settings makes one, and Intercom's old slug redirects to it.
- **Articles** (decision 17):
  - Read 25 per step, each language from Intercom's own and its translations.
  - **Bodies.** Each body is converted from Intercom's HTML by `htmlToDoc` (`server/import-html.ts`):
    paragraphs, headings, lists, quotes, code, tables, line breaks, and bold, italic, code and safe
    links. YouTube and Vimeo frames become videos.
  - **Images.** PNG and JPEG images up to 5 MB are re-hosted, checked and scanned as uploads are, as
    the article's ready images.
  - **Validation.** `normalizeDoc`, the editor's own rules, checks every body. What couldn't be kept
    (other images, other frames, unsafe links) is named in the report.
  - **Status.** A language Intercom had published is published, as revision 1 with its slug, and its
    old Intercom slug redirects to it. Drafts stay drafts. A published language with no body is
    kept as a draft and reported.
  - **Where they go.** Each article is placed in its collections, the joined section for a deep one.
    Its owner is the matched teammate who wrote it, or whoever started the import.
  - **Audience.** Intercom's *all users* becomes signed-in customers here. *Restricted* becomes
    signed-in customers too, and is reported. Everyone else's articles are public.
  - **Search and Zoe.** Articles are searchable as soon as they're imported. Zoe answers from an
    imported article only once a manager turns that on.
  - **One writer.** `importArticle` (`server/knowledge.ts`) writes them, and refuses outside an
    import.
- **Macros** (decision 19):
  - Read at Intercom's newer API version, the one that serves them. If Intercom refuses
    (403 or 404), the report says so and the rest of the import stands.
  - **Shared.** Intercom's API gives a macro no owner, so every macro is shared, owned by whoever
    started the import. One Intercom showed only to some teams is shared too, and reported.
  - **Text and placeholders.** Each macro's text is converted, and its placeholders
    (`<attribute key="…">` and `{{…}}`) become Relay's variables where Relay has one: the name, first
    name and email, the conversation's title, the teammate's name and the brand's name. Any other
    placeholder is reported.
  - **Matching.** A shared macro of the same name is matched instead of duplicated.
  - **One writer.** `importMacro` (`server/macros.ts`) writes them.
- **The Intercom client** can ask for another API version for one call. Only macros use it.
- **The Settings page** counts help centers, collections, articles and macros, and says which of
  them it's reading.
- **The stand-in** serves:
  - two help centers (one in two languages);
  - collections three levels deep;
  - articles: published, draft, signed-in-only, restricted and empty ones, with a French translation,
    a real image, a mislabelled one and an embedded frame;
  - macros with Relay's placeholder, Intercom's team visibility and an unknown placeholder;
  - and it can refuse macros.

  The local relay's own stand-in has all of it.

## Checks

- **`tests/import-help-center.test.ts`:**
  - `htmlToDoc`: an article's structure; an unsafe link dropped and named; a macro's placeholders as
    variables, an unknown one named; an empty body as nothing.
  - **The import, against the stand-in:**
    - **A dry run** writes nothing.
    - **Help centers:** on their brands, with their languages, switched off.
    - **Collections:** four nodes, the deep collection joining its section and reported, a
      collection named in French, and its old slug redirected.
    - **A published article in two languages:** its slug, its old English and French addresses
      redirected, its heading, its image a ready article image, its owner, audience and placement,
      searchable, and not Zoe's.
    - **Other articles:** a draft kept a draft; the deep collection's article placed in its section,
      without its mislabelled image and frame, both reported; a signed-in-only article; a restricted
      empty one kept a draft and reported.
    - **Macros:** shared, owned by the importer, a placeholder as a variable, and the team visibility
      and the unknown placeholder reported.
  - **The rest:**
    - a second import writes nothing;
    - in another workspace, Intercom refusing macros is reported and the run succeeds;
    - only an import writes an imported article.
- **`tests/browser/importer.spec.ts`** adds 6 articles, 3 macros, the files' exact counts (with the
  article's image), and the two help centers joining the demo's own.
- **Earlier importer tests** pass through the new stages unchanged.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

**I3b:**
- the cutover runbook: dual running, moving the messenger snippet, forwarding the support address,
  turning the help center on, and rolling back;
- the timed 100,000-conversation acceptance run.
