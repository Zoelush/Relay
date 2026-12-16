-- The agent copilot, step K3 (docs/COPILOT_STEP3.md): compose assists and translation. Additive.

-- Decision 14: the language a teammate reads and writes in (a language tag); English until changed.
ALTER TABLE teammates ADD COLUMN language text NOT NULL DEFAULT 'en' CHECK(language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$');

-- Decision 16: the workspace's translation tone, and its glossary.
ALTER TABLE copilot_settings ADD COLUMN translation_tone text NOT NULL DEFAULT 'match' CHECK(translation_tone IN ('match','formal','informal'));
CREATE TABLE copilot_glossary (
 workspace_id text NOT NULL, id text NOT NULL,
 term text NOT NULL CHECK(length(term) BETWEEN 1 AND 100),
 -- Kept exactly as it is in every language, or translated as given per language ({"fr":"…"}).
 keep boolean NOT NULL, translations jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(translations)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,id));
CREATE UNIQUE INDEX copilot_glossary_term ON copilot_glossary(workspace_id,lower(term));
ALTER TABLE copilot_glossary ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_glossary FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_glossary USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));
CREATE TRIGGER copilot_glossary_audit AFTER INSERT OR UPDATE OR DELETE ON copilot_glossary
 FOR EACH ROW EXECUTE FUNCTION audit_row('copilot_glossary','workspace','workspace_id','');

-- A customer's message translated into a teammate's language: once per message and language, shared by
-- teammates who read the same language. `same_language` records a message that needed none. A
-- teammate's rating says how good it was (decision: per-message quality feedback).
CREATE TABLE copilot_translations (
 workspace_id text NOT NULL, part_id text NOT NULL, language text NOT NULL,
 conversation_id text NOT NULL, from_language text, same_language boolean NOT NULL DEFAULT false,
 body text NOT NULL, model text NOT NULL,
 rating text CHECK(rating IN ('good','bad')), rated_by text, rated_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,part_id,language),
 FOREIGN KEY(workspace_id,part_id) REFERENCES conversation_parts(workspace_id,id),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id));
CREATE INDEX copilot_translations_conversation ON copilot_translations(workspace_id,conversation_id);
ALTER TABLE copilot_translations ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_translations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_translations USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- Decision 15: the conversations a teammate has asked to read translated.
CREATE TABLE copilot_translating (
 workspace_id text NOT NULL, conversation_id text NOT NULL, teammate_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,conversation_id,teammate_id),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id),
 FOREIGN KEY(workspace_id,teammate_id) REFERENCES teammates(workspace_id,id) ON DELETE CASCADE);
ALTER TABLE copilot_translating ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_translating FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_translating USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- Decision 3: a reply sent as copilot's translation keeps the teammate's original beside it, internal
-- only, with the language it was translated into.
ALTER TABLE copilot_uses ADD COLUMN original text;
ALTER TABLE copilot_uses ADD COLUMN language text;
ALTER TABLE copilot_uses ADD CONSTRAINT copilot_uses_translation_check
 CHECK(capability<>'translate' OR (original IS NOT NULL AND language IS NOT NULL));
