CREATE TABLE owner_sessions (
  digest TEXT PRIMARY KEY NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TABLE login_limits (
  bucket TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
