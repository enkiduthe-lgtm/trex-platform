CREATE TABLE dealer_chat_groups (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id),
 name varchar(60) NOT NULL, members uuid[] NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dealer_chat_group_owner ON dealer_chat_groups(owner_id);
CREATE TABLE dealer_chat_messages (
 id uuid PRIMARY KEY, seq bigserial UNIQUE, room text NOT NULL,
 sender uuid NOT NULL REFERENCES users(id), dealer uuid REFERENCES dealers(id),
 sender_role text NOT NULL, body varchar(2000) NOT NULL, mime text, content bytea,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (body<>'' OR content IS NOT NULL), CHECK (octet_length(content)<=3145728)
);
CREATE TABLE dealer_chat_receipts (
 message uuid NOT NULL REFERENCES dealer_chat_messages(id) ON DELETE CASCADE,
 room text NOT NULL, recipient uuid NOT NULL REFERENCES users(id), seen_at timestamptz,
 PRIMARY KEY(message,recipient)
);
CREATE INDEX dealer_chat_inbox ON dealer_chat_receipts(recipient,room,message);
CREATE INDEX dealer_chat_unread ON dealer_chat_receipts(recipient,room) WHERE seen_at IS NULL;
CREATE INDEX dealer_chat_history ON dealer_chat_messages(room,seq DESC);
