-- Rollback for 0124_workspace_addresses: the earlier code never reads the table.
-- Hosts configured with RELAY_APP_DOMAIN stop resolving, so set RELAY_WORKSPACE_ID first.
DROP TABLE IF EXISTS workspace_addresses;
