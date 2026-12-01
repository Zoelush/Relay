-- Rollback for 0114_teammate_attributes: the earlier code has no teammate type, so each teammate
-- attribute becomes text, keeping its values (each a teammate's id) where they are.
ALTER TABLE attribute_definitions DROP CONSTRAINT attribute_definitions_teammate_check;
UPDATE attribute_definitions SET value_type='string' WHERE value_type='teammate';
ALTER TABLE attribute_definitions DROP CONSTRAINT attribute_definitions_value_type_check;
ALTER TABLE attribute_definitions ADD CONSTRAINT attribute_definitions_value_type_check
 CHECK(value_type IN ('string','integer','float','boolean','date','options'));
