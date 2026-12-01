-- Rollback for 0111_custom_objects: the earlier code has no custom objects, so their records, values,
-- links, reference fields and types go, and their typed fields (attribute definitions owned by an
-- object type) with them. Run only if no custom object data needs keeping.
DELETE FROM workspace_features WHERE name='custom_objects_v1';
DROP TABLE object_record_links;
DROP TABLE object_record_values;
DROP TABLE object_records;
DROP TABLE object_reference_fields;
ALTER TABLE attribute_definitions DROP CONSTRAINT attribute_object_owner;
ALTER TABLE attribute_definitions DROP CONSTRAINT attribute_object_type;
DROP INDEX attribute_definitions_object_key;
ALTER TABLE attribute_definitions DISABLE TRIGGER archive_only_attributes;
DELETE FROM attribute_definitions WHERE owner_type='object';
ALTER TABLE attribute_definitions ENABLE TRIGGER archive_only_attributes;
ALTER TABLE attribute_definitions DROP COLUMN object_type_id;
DROP TABLE object_types;
