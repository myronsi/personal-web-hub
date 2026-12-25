CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  type text NOT NULL,
  data jsonb NOT NULL
);

CREATE INDEX audit_log_wrong_code_idx ON audit_log (at)
  WHERE type = 'auth.login.failed' AND data ->> 'reason' = 'invalid_code';
