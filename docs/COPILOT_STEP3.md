# Phase 10, step K3: writing help and translation

Plan: `docs/COPILOT_PLAN.md` (decisions 3 and 14 to 16, asked 14 December 2026). Migration
`db/postgres/0129_copilot_translation.sql`, rollback `db/rollback/0129_copilot_translation.sql`. Behind
`copilot_v1`, as K1.

## What a teammate sees

- **Writing help…**, a list beside the other copilot buttons: Expand, Make shorter, Make friendlier, Make
  more formal, Fix grammar. It works on the selected text, or the whole draft when nothing is selected
  (up to 5,000 characters), in a reply or a note. The new text streams into the panel, with the
  conversation as context. **Replace** puts it where the text was. If the text was changed meanwhile,
  nothing is replaced and the teammate is told to ask again.
- **Translation in a conversation** (decision 15). When the customer mostly writes in a language other
  than the teammate's, a bar above the messages says so and offers **Translate this conversation**.
  - Once it's on, every customer message shows copilot's translation under it, new messages included.
    Each has a good or poor rating.
  - A message already in the teammate's language costs nothing and shows nothing extra.
  - A translation is kept per message and language, so another teammate reading the same language
    pays nothing for it.
  - **Stop translating** hides them again. It's per teammate and per conversation.
- **Translate to <language>**, beside the buttons, when the customer writes in another language. It
  translates the teammate's draft into the customer's language, in the workspace's tone and following
  its glossary.
  - **Use translation** replaces the draft with it, as an editable draft (decision 3), marked
    "Translated into French by copilot · review before sending" until it's edited or sent.
  - The customer receives only the translation. Under the sent reply, teammates can show the
    original ("Show your original"). The original is internal and kept beside the part, never in its data.
- **Your profile** has a **Language** (decision 14): the language you read and write in, English until
  changed. Copilot translates into and from it.
- **Settings › Copilot** has the two new capabilities, "Writing help" and "Translation", and a
  **Translation** card (decision 16):
  - the tone of translated replies: as the customer writes, formal or informal;
  - the glossary: terms kept exactly as they are (product names), or translated one way per language.
    Glossary changes are in the audit log.

## How it works

- **Writing help** is `capability: "compose"` with `action` and `text`. It reads public messages only,
  as a suggestion does, and searches no knowledge. The text goes into the prompt as a `<draft>` block,
  data and not instructions, and the finished text passes `guardText` with the draft counted as given.
  The composer's `selection()` and `replaceRange()` (`agent/composer.tsx`) carry the range. The
  replacement checks the text is still what was sent.
- **A reply's translation** is `capability: "translate"` with `text` and `to`. The prompt carries the
  tone (`TRANSLATION_TONES`) and the glossary's lines for that language (`glossaryLines`).
- **A conversation's translation** is `capability: "translate"` with `partIds` (at most 20), routed to
  `translateMessages`:
  1. It checks access, the capability, and that the teammate switched it on for this conversation
     (`copilot_translating`; 409 `TRANSLATION_OFF` otherwise, so nothing is spent unasked).
  2. It reads only this conversation's public customer messages among the ids.
  3. It serves kept translations (`copilot_translations`) as they are.
  4. A message `detectLanguage` finds in the teammate's language is kept with `same_language`, with no
     model call.
  5. Every other message is one model call through `setUp` and `generate`, so it's redacted, recorded
     in `ai_model_calls` and guarded like every other call. It's stored with the workspace's redaction
     rules.

  Each message arrives as a `translation` event.
- **The inbox** (`useCopilotTranslations` in `agent/copilot.tsx`) reads `GET copilot-translations`: whether
  it's on, the teammate's language, the customer's language, kept translations and originals. While it's
  on, it asks for any customer message without a translation, a batch at a time, as messages arrive.
  The timeline's `Message` reads them from the `CopilotTranslations` context.
- **The customer's language** is the one most of their last five messages are in (the latest breaks a
  tie), so one English "thank you" doesn't switch it.
- **A translated reply's record** is `command`'s `copilot: { capability: "translate", original, language,
  edited }`. It's kept in `copilot_uses` (the original redacted as stored text), beside the part.

## Migration 0129

- `teammates.language` (a language tag, `en` by default).
- `copilot_settings.translation_tone` (`match`, `formal`, `informal`).
- `copilot_glossary`, with the audit trigger.
- `copilot_translations` (per part and language, with the rating).
- `copilot_translating` (per conversation and teammate).
- `copilot_uses.original` and `language`, required for a translation.

All are under row-level security.
- **Erasure:** the translations and the switches are in erasure's cascade by conversation. The glossary
  holds no personal data.
- **Test workspaces:** the glossary is copied to a test workspace; translations and switches aren't.
- **Rollback:** leaves everything. The earlier code reads none of it, and dropping would lose ratings and
  originals.

## Tests

- `tests/copilot-translation.test.ts`:
  - what the inbox learns (the languages, nothing on);
  - refused until switched on;
  - messages translated, with one already in English needing no call;
  - kept and shared with another teammate;
  - too many ids refused, and another conversation's ids skipped;
  - ratings;
  - tone and glossary (managers only, audited, a duplicate refused);
  - a reply translated with both in the prompt;
  - writing help's prompt and stand-in, with a bad action and too much text refused;
  - a sent translation's original kept beside it, never in its data;
  - the profile's language, validated, with a new language translated anew;
  - another workspace refused;
  - switched off for the workspace;
  - the rollback.
- `tests/copilot.test.ts`, `tests/settings.test.ts`: the new capabilities and the profile's language.
- `tests/browser/copilot-translation.spec.ts`:
  - **happy path:** translation switched on and both messages translated, one rated; the draft made
    shorter and its grammar fixed in place; translated into French, used, marked and sent; the original
    shown under it; switched off again;
  - **failure path:** writing help with an empty draft and translating an empty reply say what to do
    and ask nothing; a manager switches translation off, sets the tone and adds a term; the conversation
    then offers no translation and nothing is spent.

## Not in K3

Titles, topics, similar conversations, and copilot access in Settings › Teammates (K4); the help article
(with K4).
