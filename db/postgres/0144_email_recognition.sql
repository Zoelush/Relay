-- Recognising someone who comes from an email (phase 13, step O4d, docs/OUTBOUND_STEP17.md), behind
-- `outbound_recognise_v1` (with `outbound_email_v1`). Additive.

-- The one device that came from an email's link: whom the email was sent to, and what a teammate said.
-- One row an email (the entry), so a forwarded email that was already used suggests nobody. Nothing is
-- kept until a device arrives: the link's token is signed, not stored. The entry isn't a foreign key,
-- since entries can go (a deleted conversation's) while this stays.
CREATE TABLE email_recognitions (
 workspace_id text NOT NULL, entry_id text NOT NULL, message_id text NOT NULL, contact_id text NOT NULL, identity_id text NOT NULL,
 status text NOT NULL CHECK(status IN ('suggested','confirmed','declined','separated','proved')),
 merge_id text, created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz, decided_by text,
 PRIMARY KEY(workspace_id,entry_id), CHECK(status<>'confirmed' OR merge_id IS NOT NULL),
 FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id),
 FOREIGN KEY(workspace_id,identity_id) REFERENCES identities(workspace_id,id));
CREATE INDEX email_recognitions_identity ON email_recognitions(workspace_id,identity_id);
CREATE INDEX email_recognitions_contact ON email_recognitions(workspace_id,contact_id);

ALTER TABLE email_recognitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_recognitions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON email_recognitions USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_recognise_v1',false FROM workspace ON CONFLICT DO NOTHING;
