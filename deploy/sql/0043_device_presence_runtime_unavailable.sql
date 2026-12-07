ALTER TABLE device_presence
  ADD COLUMN runtime_unavailable jsonb,
  ADD CONSTRAINT device_presence_runtime_unavailable_shape
    CHECK (runtime_unavailable IS NULL OR jsonb_typeof(runtime_unavailable) = 'array');
