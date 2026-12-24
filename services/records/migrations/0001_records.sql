CREATE TABLE records (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  type text NOT NULL CHECK (type = 'note'),
  revision integer NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL CHECK (created_by IN ('user', 'ai')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX records_owner_idx ON records (owner_id, id DESC);

CREATE TABLE record_versions (
  record_id uuid NOT NULL REFERENCES records (id),
  revision integer NOT NULL CHECK (revision > 0),
  fields jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL CHECK (created_by IN ('user', 'ai')),
  PRIMARY KEY (record_id, revision)
);
