-- Invite-only event RSVP (link-token gated; served via the event-rsvp edge function with service role).
create table if not exists invite_events (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  token text unique not null,
  title text not null,
  location text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  capacity int not null default 10,
  note text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists invite_rsvps (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references invite_events(id) on delete cascade,
  name text not null,
  email text not null,
  phone text,
  status text not null default 'confirmed',
  cancel_token uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz
);

create unique index if not exists invite_rsvps_event_email
  on invite_rsvps (event_id, lower(email)) where status = 'confirmed';

alter table invite_events enable row level security;
alter table invite_rsvps enable row level security;

-- Admins can view RSVPs from the portal (read-only); all writes go through the edge function.
create policy "invite_events admin read" on invite_events for select using (is_admin());
create policy "invite_rsvps admin read" on invite_rsvps for select using (is_admin());
