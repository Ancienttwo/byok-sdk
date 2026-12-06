-- Wire v9 starts on an empty store. Check the whole BYOK schema before
-- setting its wire epoch. Reads include descendant partitions.
DO $$
DECLARE
  relation record;
  occupied boolean;
BEGIN
  FOR relation IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema()
       AND c.relkind IN ('r', 'p')
       AND c.relname NOT IN ('byok_schema_migration', 'byok_wire_epoch', 'tenant_erasure_operation')
     ORDER BY c.relname
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I)', current_schema(), relation.relname) INTO occupied;
    IF occupied THEN
      RAISE EXCEPTION '0042_wire_v9: table % holds rows; drain first and create a new database for wire v9.', relation.relname;
    END IF;
  END LOOP;
END;
$$;

UPDATE byok_wire_epoch SET epoch = 9 WHERE singleton;
