-- Drop the default (timestamp DESC) index TimescaleDB's create_hypertable added to the datapoint hypertables.
--
-- The primary key (timestamp, entity_id, attribute_name) already leads with timestamp and can be scanned backwards,
-- so the extra index only adds write cost to every datapoint insert. DROP INDEX on a hypertable is propagated to all
-- of its chunks.
DROP INDEX IF EXISTS ${schemaName}.asset_datapoint_timestamp_idx;
DROP INDEX IF EXISTS ${schemaName}.asset_predicted_datapoint_timestamp_idx;
