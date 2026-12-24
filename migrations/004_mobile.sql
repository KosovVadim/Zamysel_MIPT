alter table projects add column description text not null default '';
alter table invitations add column shared boolean not null default false;
alter table memberships add column seen_seq integer not null default 0;
