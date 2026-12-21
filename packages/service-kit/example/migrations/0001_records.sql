-- Tables are unqualified: the migration runner sets search_path to the service schema.
CREATE TABLE records (
  id uuid PRIMARY KEY,
  type text NOT NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE entity_links (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source text NOT NULL,
  target text NOT NULL,
  kind text NOT NULL,
  broken boolean NOT NULL DEFAULT false
);
CREATE INDEX entity_links_target_idx ON entity_links (target);
