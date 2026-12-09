-- Phase 17 L1a (docs/LAUNCH_PLAN.md, decision 8; docs/LAUNCH_STEP1.md): each workspace has its own
-- address, <address>.<Relay's domain>. The host's signed proof names the address, and the API finds
-- the workspace here before anything else runs.
--
-- The addresses live in a tenant of their own, '__addresses__', as the App directory lives in
-- '__directory__': row-level security like every table, and no workspace row, so nothing that walks
-- workspaces ever finds it. There is no foreign key to workspace: the address is claimed, in its own
-- transaction, before the workspace it names is made (and released if making it fails).
CREATE TABLE workspace_addresses (
 workspace_id text NOT NULL CHECK(workspace_id='__addresses__'),
 address text NOT NULL CHECK(address ~ '^[a-z][a-z0-9-]{1,38}[a-z0-9]$' AND address NOT LIKE '%--%'),
 target text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 created_by text NOT NULL,
 PRIMARY KEY(workspace_id,address),
 UNIQUE(workspace_id,target));
ALTER TABLE workspace_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_addresses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON workspace_addresses USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));
