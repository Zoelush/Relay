-- Finishing phase 01, P3 (docs/PEOPLE_STEP6.md): custom objects, behind `custom_objects_v1`.
-- Additive.
--
-- An object type: the workspace's own kind of record (an order, a subscription, a shipment).
-- `key` names it in the API (`/custom_objects/order/records`), so it's fixed once made. Types are
-- archived, never deleted: records and references keep their meaning.
CREATE TABLE object_types (
 workspace_id text NOT NULL REFERENCES workspace(id), id text NOT NULL,
 key text NOT NULL CHECK(key ~ '^[a-z][a-z0-9_]{0,39}$'),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
 description text NOT NULL DEFAULT '' CHECK(length(description)<=500),
 archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,key));

-- A type's typed fields are attribute definitions (owner `object`, which 0002 reserved), each
-- belonging to its type; a name is unique within the type, whatever its case.
ALTER TABLE attribute_definitions ADD COLUMN object_type_id text;
ALTER TABLE attribute_definitions ADD CONSTRAINT attribute_object_type FOREIGN KEY(workspace_id,object_type_id) REFERENCES object_types(workspace_id,id);
ALTER TABLE attribute_definitions ADD CONSTRAINT attribute_object_owner CHECK((owner_type='object')=(object_type_id IS NOT NULL));
CREATE UNIQUE INDEX attribute_definitions_object_key ON attribute_definitions(workspace_id,object_type_id,lower(name)) WHERE owner_type='object';

-- A type's reference fields: to a contact, a company, a conversation or another type's records,
-- holding one or many. Archived, never deleted.
CREATE TABLE object_reference_fields (
 workspace_id text NOT NULL, id text NOT NULL, object_type_id text NOT NULL,
 name text NOT NULL CHECK(name ~ '^[A-Za-z0-9_.-]{1,64}$'),
 target text NOT NULL CHECK(target IN ('contact','company','conversation','object')),
 target_type_id text,
 cardinality text NOT NULL CHECK(cardinality IN ('one','many')),
 archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,object_type_id) REFERENCES object_types(workspace_id,id),
 FOREIGN KEY(workspace_id,target_type_id) REFERENCES object_types(workspace_id,id),
 CHECK((target='object')=(target_type_id IS NOT NULL)));
CREATE UNIQUE INDEX object_reference_fields_name ON object_reference_fields(workspace_id,object_type_id,lower(name));

-- A record, found by the customer's own id within its type (so their syncs are safe to repeat).
CREATE TABLE object_records (
 workspace_id text NOT NULL, id text NOT NULL, object_type_id text NOT NULL,
 external_id text NOT NULL CHECK(length(external_id) BETWEEN 1 AND 200),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 version bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,object_type_id,external_id),
 FOREIGN KEY(workspace_id,object_type_id) REFERENCES object_types(workspace_id,id));

-- A record's typed values, as contacts' and companies' are (P1a, P1b).
CREATE TABLE object_record_values (
 workspace_id text NOT NULL, record_id text NOT NULL, attribute_id text NOT NULL,
 text_value text CHECK(length(text_value)<=255),
 number_value numeric,
 bool_value boolean,
 date_value timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(num_nonnulls(text_value,number_value,bool_value,date_value)=1),
 PRIMARY KEY(workspace_id,record_id,attribute_id),
 FOREIGN KEY(workspace_id,record_id) REFERENCES object_records(workspace_id,id),
 FOREIGN KEY(workspace_id,attribute_id) REFERENCES attribute_definitions(workspace_id,id));
CREATE INDEX object_values_text ON object_record_values(workspace_id,attribute_id,lower(text_value)) WHERE text_value IS NOT NULL;
CREATE INDEX object_values_number ON object_record_values(workspace_id,attribute_id,number_value) WHERE number_value IS NOT NULL;

-- A reference field's value: one row per thing it points at. The target is a contact, company,
-- conversation or record of this workspace (checked by the one writer). Looked up both ways: a
-- record's references, and the records that point at a person, company or conversation.
CREATE TABLE object_record_links (
 workspace_id text NOT NULL, record_id text NOT NULL, field_id text NOT NULL,
 target text NOT NULL CHECK(target IN ('contact','company','conversation','object')),
 target_id text NOT NULL,
 PRIMARY KEY(workspace_id,record_id,field_id,target_id),
 FOREIGN KEY(workspace_id,record_id) REFERENCES object_records(workspace_id,id),
 FOREIGN KEY(workspace_id,field_id) REFERENCES object_reference_fields(workspace_id,id));
CREATE INDEX object_links_target ON object_record_links(workspace_id,target,target_id,record_id);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['object_types','object_reference_fields','object_records','object_record_values','object_record_links'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;

-- A type and its reference fields are configuration: their changes are in the audit log (its
-- typed fields already are, as attributes).
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON object_types FOR EACH ROW EXECUTE FUNCTION audit_row('object_type','object_type','id','name');
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON object_reference_fields FOR EACH ROW EXECUTE FUNCTION audit_row('object_reference','object_reference','id','name');

-- Off for every workspace until turned on.
INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'custom_objects_v1',false FROM workspace ON CONFLICT DO NOTHING;
