CREATE TABLE replaced_device_tokens (
  token_hash bytea PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES devices (id)
);
