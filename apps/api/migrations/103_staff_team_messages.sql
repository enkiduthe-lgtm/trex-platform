CREATE TABLE staff_team_messages (
  id uuid PRIMARY KEY,
  sender_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_team_messages_recent_idx ON staff_team_messages(created_at DESC,id DESC);
