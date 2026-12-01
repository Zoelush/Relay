-- Finishing phase 01, P4b2 (docs/PEOPLE_STEP9.md): the teammate attribute type (decision 23). A
-- teammate attribute's value is a teammate's id, kept as text in the typed text column
-- (contact_attribute_values, company_attribute_values) or string_value (conversation_attribute_values),
-- with no foreign key: a teammate who leaves stays as the value until it's changed. The writer checks
-- the teammate is current when it's written. The API and the inbox set one; the messenger never does,
-- and custom objects' fields don't have the type.
ALTER TABLE attribute_definitions DROP CONSTRAINT attribute_definitions_value_type_check;
ALTER TABLE attribute_definitions ADD CONSTRAINT attribute_definitions_value_type_check
 CHECK(value_type IN ('string','integer','float','boolean','date','options','teammate'));
ALTER TABLE attribute_definitions ADD CONSTRAINT attribute_definitions_teammate_check
 CHECK(value_type<>'teammate' OR (owner_type IN ('contact','company','conversation') AND NOT messenger_writes));
