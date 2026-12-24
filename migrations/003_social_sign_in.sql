alter table users alter column password_hash drop not null;
alter table users add column auth_provider text check (auth_provider in ('github', 'google'));
alter table users add column auth_subject text;
alter table users add constraint users_auth_identity check (
  (password_hash is not null and auth_provider is null and auth_subject is null)
  or (password_hash is null and auth_provider is not null and auth_subject is not null)
);
alter table users add unique (auth_provider, auth_subject);

create table social_sign_in_attempts (
  state_hash text primary key,
  browser_hash text not null,
  provider text not null check (provider in ('github', 'google')),
  verifier text not null,
  nonce text not null,
  return_path text not null,
  expires_at timestamptz not null
);
create index social_sign_in_expiration on social_sign_in_attempts(expires_at);
