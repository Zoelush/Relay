-- Finishing phase 01, P4b1 (docs/PEOPLE_STEP8.md): each attribute's protections — whether the API,
-- the messenger and the inbox may write it. Additive. Every attribute so far keeps what could
-- already write it: the API and the inbox may, the messenger may not (decision 22: it writes only
-- through a signed claim, and only an attribute that allows it). Workflows aren't bound (decision 26).
-- Changes are audited by 0081's trigger on attribute_definitions.
ALTER TABLE attribute_definitions
 ADD COLUMN api_writes boolean NOT NULL DEFAULT true,
 ADD COLUMN messenger_writes boolean NOT NULL DEFAULT false,
 ADD COLUMN inbox_writes boolean NOT NULL DEFAULT true;
