-- Phase 17, I2a (docs/IMPORT_STEP2.md): conversations imported from Intercom say so, for the inbox
-- ("Imported from Intercom") and for anything that must treat history differently. Additive.
ALTER TABLE conversations ADD COLUMN imported_from text CHECK(imported_from IS NULL OR imported_from='intercom');
