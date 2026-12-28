-- CapNord GPS — signalements communautaires
-- Projet Supabase séparé : CapNord-GPS
-- À exécuter une fois dans SQL Editor > New query > Run.
-- Script idempotent : il peut être relancé sans effacer les signalements.
--
-- Confidentialité :
-- - aucun courriel demandé aux automobilistes;
-- - aucun suivi continu, seulement le point choisi pour un signalement;
-- - coordonnées arrondies à 5 décimales;
-- - identifiant d'appareil et IP seulement sous forme d'empreinte hachée
--   pour limiter le spam et les votes multiples;
-- - aucune lecture directe des tables depuis le navigateur : RPC bornées.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.community_reports (
  id uuid primary key default gen_random_uuid(),
  report_type text not null check (report_type in (
    'construction','police','accident','closure','traffic','hazard','stopped','weather'
  )),
  lat double precision not null check (lat between -90 and 90),
  lon double precision not null check (lon between -180 and 180),
  description text not null default '' check (char_length(description) <= 80),
  status text not null default 'active' check (status in (
    'active','gone','hidden','pending_review','expired'
  )),
  creator_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists public.community_report_votes (
  report_id uuid not null references public.community_reports(id) on delete cascade,
  actor_hash text not null,
  vote text not null check (vote in ('still','gone')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (report_id, actor_hash)
);

create table if not exists public.community_report_abuse (
  report_id uuid not null references public.community_reports(id) on delete cascade,
  actor_hash text not null,
  created_at timestamptz not null default now(),
  primary key (report_id, actor_hash)
);

create table if not exists public.community_report_rate_events (
  id bigint generated always as identity primary key,
  actor_hash text not null,
  action text not null check (action in ('create','vote','abuse')),
  created_at timestamptz not null default now()
);

create table if not exists public.capnord_team_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin','moderator')),
  created_at timestamptz not null default now()
);

create table if not exists public.capnord_moderation_log (
  id bigint generated always as identity primary key,
  report_id uuid references public.community_reports(id) on delete set null,
  actor_user_id uuid,
  action text not null,
  note text not null default '' check (char_length(note) <= 300),
  created_at timestamptz not null default now()
);

create index if not exists community_reports_active_idx
  on public.community_reports (status, expires_at, report_type);
create index if not exists community_reports_lat_lon_idx
  on public.community_reports (lat, lon);
create index if not exists community_report_votes_report_idx
  on public.community_report_votes (report_id, vote);
create index if not exists community_report_abuse_report_idx
  on public.community_report_abuse (report_id);
create index if not exists community_report_rate_actor_idx
  on public.community_report_rate_events (actor_hash, action, created_at desc);
create index if not exists capnord_moderation_log_created_idx
  on public.capnord_moderation_log (created_at desc);

alter table public.community_reports enable row level security;
alter table public.community_report_votes enable row level security;
alter table public.community_report_abuse enable row level security;
alter table public.community_report_rate_events enable row level security;
alter table public.capnord_team_roles enable row level security;
alter table public.capnord_moderation_log enable row level security;

-- Aucun accès direct aux tables pour anon/authenticated.
-- Les fonctions security definer ci-dessous sont la seule porte d'entrée.
revoke all on table public.community_reports from public, anon, authenticated;
revoke all on table public.community_report_votes from public, anon, authenticated;
revoke all on table public.community_report_abuse from public, anon, authenticated;
revoke all on table public.community_report_rate_events from public, anon, authenticated;
revoke all on table public.capnord_team_roles from public, anon, authenticated;
revoke all on table public.capnord_moderation_log from public, anon, authenticated;

create or replace function public.capnord_distance_m(
  p_lat1 double precision, p_lon1 double precision,
  p_lat2 double precision, p_lon2 double precision
)
returns double precision
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select 6371000.0 * 2.0 * asin(sqrt(
    power(sin(radians(p_lat2 - p_lat1) / 2.0), 2) +
    cos(radians(p_lat1)) * cos(radians(p_lat2)) *
    power(sin(radians(p_lon2 - p_lon1) / 2.0), 2)
  ));
$$;

create or replace function public.capnord_report_expiry(p_type text)
returns interval
language sql
immutable
set search_path = public, extensions, pg_temp
as $$
  select case p_type
    when 'construction' then interval '7 days'
    when 'police' then interval '45 minutes'
    when 'accident' then interval '2 hours'
    when 'closure' then interval '24 hours'
    when 'traffic' then interval '45 minutes'
    when 'hazard' then interval '4 hours'
    when 'stopped' then interval '1 hour'
    when 'weather' then interval '3 hours'
    else interval '1 hour'
  end;
$$;

create or replace function public.capnord_actor_hash(p_device_token text)
returns text
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_headers jsonb;
  v_ip text := '';
begin
  if p_device_token is null
     or char_length(p_device_token) < 16
     or char_length(p_device_token) > 128 then
    raise exception 'invalid_device_token' using errcode = '22023';
  end if;
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
    v_ip := split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1);
  exception when others then
    v_ip := '';
  end;
  return encode(digest('capnord-gps|' || p_device_token || '|' || trim(v_ip), 'sha256'), 'hex');
end;
$$;

create or replace function public.capnord_check_rate(
  p_actor_hash text, p_action text, p_limit integer
)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_actor_hash || ':' || p_action, 0));
  select count(*) into v_count
  from public.community_report_rate_events e
  where e.actor_hash = p_actor_hash
    and e.action = p_action
    and e.created_at > now() - interval '1 hour';
  if v_count >= p_limit then
    raise exception 'rate_limit_exceeded' using errcode = 'P0001';
  end if;
  insert into public.community_report_rate_events (actor_hash, action)
  values (p_actor_hash, p_action);
  -- Nettoyage léger des anciens événements anti-spam.
  delete from public.community_report_rate_events e
  where e.created_at < now() - interval '7 days';
end;
$$;

create or replace function public.capnord_is_team()
returns boolean
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select exists (
    select 1
    from public.capnord_team_roles tr
    where tr.user_id = auth.uid()
      and tr.role in ('admin','moderator')
  );
$$;

-- Créer un signalement, ou fusionner avec un signalement actif du même type
-- situé à moins de 250 m. La fusion ajoute une confirmation « encore là ».
create or replace function public.create_community_report(
  p_type text,
  p_lat double precision,
  p_lon double precision,
  p_description text,
  p_device_token text
)
returns table (
  report_id uuid,
  report_type text,
  lat double precision,
  lon double precision,
  description text,
  status text,
  created_at timestamptz,
  expires_at timestamptz,
  still_count bigint,
  gone_count bigint,
  abuse_count bigint,
  my_vote text,
  merged boolean
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor text;
  v_description text := trim(coalesce(p_description, ''));
  v_lat double precision := round(p_lat::numeric, 5)::double precision;
  v_lon double precision := round(p_lon::numeric, 5)::double precision;
  v_existing public.community_reports%rowtype;
  v_report public.community_reports%rowtype;
  v_merged boolean := false;
begin
  if p_type not in ('construction','police','accident','closure','traffic','hazard','stopped','weather') then
    raise exception 'invalid_report_type' using errcode = '22023';
  end if;
  if p_lat is null or p_lon is null or p_lat < -90 or p_lat > 90 or p_lon < -180 or p_lon > 180 then
    raise exception 'invalid_coordinates' using errcode = '22023';
  end if;
  if char_length(v_description) > 80
     or v_description ~* '(https?://|www\.)'
     or v_description ~* '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}'
     or v_description ~ '(\+?[0-9][0-9 .()-]{7,}[0-9])' then
    raise exception 'invalid_description' using errcode = '22023';
  end if;

  v_actor := public.capnord_actor_hash(p_device_token);
  perform public.capnord_check_rate(v_actor, 'create', 6);

  select r.* into v_existing
  from public.community_reports r
  where r.report_type = p_type
    and r.status = 'active'
    and r.expires_at > now()
    and public.capnord_distance_m(v_lat, v_lon, r.lat, r.lon) <= 250
  order by public.capnord_distance_m(v_lat, v_lon, r.lat, r.lon), r.created_at desc
  limit 1
  for update;

  if found then
    v_merged := true;
    if v_existing.creator_hash <> v_actor then
      insert into public.community_report_votes (report_id, actor_hash, vote)
      values (v_existing.id, v_actor, 'still')
      on conflict (report_id, actor_hash) do update
        set vote = 'still', updated_at = now();
    end if;
    update public.community_reports r
    set expires_at = greatest(
          r.expires_at,
          least(now() + public.capnord_report_expiry(p_type),
                r.created_at + public.capnord_report_expiry(p_type) * 3)
        ),
        updated_at = now()
    where r.id = v_existing.id
    returning r.* into v_report;
  else
    insert into public.community_reports (
      report_type, lat, lon, description, status, creator_hash, expires_at
    ) values (
      p_type, v_lat, v_lon, v_description, 'active', v_actor,
      now() + public.capnord_report_expiry(p_type)
    )
    returning * into v_report;
  end if;

  return query
  select
    v_report.id, v_report.report_type, v_report.lat, v_report.lon,
    v_report.description, v_report.status, v_report.created_at, v_report.expires_at,
    (select count(*) from public.community_report_votes v
      where v.report_id = v_report.id and v.vote = 'still'),
    (select count(*) from public.community_report_votes v
      where v.report_id = v_report.id and v.vote = 'gone'),
    (select count(*) from public.community_report_abuse a
      where a.report_id = v_report.id),
    (select v.vote from public.community_report_votes v
      where v.report_id = v_report.id and v.actor_hash = v_actor),
    v_merged;
end;
$$;

-- Lister seulement les signalements actifs et non expirés dans un rayon borné.
-- Le centre de recherche n'est pas enregistré dans les tables CapNord.
create or replace function public.list_community_reports(
  p_lat double precision,
  p_lon double precision,
  p_radius_m integer,
  p_limit integer,
  p_device_token text
)
returns table (
  report_id uuid,
  report_type text,
  lat double precision,
  lon double precision,
  description text,
  status text,
  created_at timestamptz,
  expires_at timestamptz,
  still_count bigint,
  gone_count bigint,
  abuse_count bigint,
  my_vote text,
  distance_m double precision
)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor text;
  v_radius integer := least(greatest(coalesce(p_radius_m, 25000), 100), 50000);
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
begin
  if p_lat is null or p_lon is null or p_lat < -90 or p_lat > 90 or p_lon < -180 or p_lon > 180 then
    raise exception 'invalid_coordinates' using errcode = '22023';
  end if;
  v_actor := public.capnord_actor_hash(p_device_token);

  return query
  select
    r.id, r.report_type, r.lat, r.lon, r.description, r.status,
    r.created_at, r.expires_at,
    (select count(*) from public.community_report_votes v
      where v.report_id = r.id and v.vote = 'still'),
    (select count(*) from public.community_report_votes v
      where v.report_id = r.id and v.vote = 'gone'),
    (select count(*) from public.community_report_abuse a
      where a.report_id = r.id),
    (select v.vote from public.community_report_votes v
      where v.report_id = r.id and v.actor_hash = v_actor),
    public.capnord_distance_m(p_lat, p_lon, r.lat, r.lon)
  from public.community_reports r
  where r.status = 'active'
    and r.expires_at > now()
    and public.capnord_distance_m(p_lat, p_lon, r.lat, r.lon) <= v_radius
  order by public.capnord_distance_m(p_lat, p_lon, r.lat, r.lon), r.created_at desc
  limit v_limit;
end;
$$;

-- Confirmation « encore là » / « plus là », un vote par appareil+IP hachés.
-- Trois « plus là » de plus que les « encore là » retirent le signalement.
create or replace function public.vote_community_report(
  p_report_id uuid,
  p_vote text,
  p_device_token text
)
returns table (
  report_id uuid,
  report_type text,
  lat double precision,
  lon double precision,
  description text,
  status text,
  created_at timestamptz,
  expires_at timestamptz,
  still_count bigint,
  gone_count bigint,
  abuse_count bigint,
  my_vote text
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor text;
  v_report public.community_reports%rowtype;
  v_still bigint;
  v_gone bigint;
begin
  if p_vote not in ('still','gone') then
    raise exception 'invalid_vote' using errcode = '22023';
  end if;
  v_actor := public.capnord_actor_hash(p_device_token);
  perform public.capnord_check_rate(v_actor, 'vote', 60);

  select r.* into v_report
  from public.community_reports r
  where r.id = p_report_id
  for update;
  if not found or v_report.status <> 'active' or v_report.expires_at <= now() then
    raise exception 'report_not_active' using errcode = 'P0002';
  end if;

  insert into public.community_report_votes (report_id, actor_hash, vote)
  values (p_report_id, v_actor, p_vote)
  on conflict (report_id, actor_hash) do update
    set vote = excluded.vote, updated_at = now();

  select
    count(*) filter (where v.vote = 'still'),
    count(*) filter (where v.vote = 'gone')
  into v_still, v_gone
  from public.community_report_votes v
  where v.report_id = p_report_id;

  if p_vote = 'still' then
    update public.community_reports r
    set expires_at = greatest(
          r.expires_at,
          least(now() + public.capnord_report_expiry(r.report_type),
                r.created_at + public.capnord_report_expiry(r.report_type) * 3)
        ),
        updated_at = now()
    where r.id = p_report_id
    returning r.* into v_report;
  elsif v_gone >= 3 and v_gone > v_still + 1 then
    update public.community_reports r
    set status = 'gone', expires_at = now(), updated_at = now()
    where r.id = p_report_id
    returning r.* into v_report;
  end if;

  return query
  select
    v_report.id, v_report.report_type, v_report.lat, v_report.lon,
    v_report.description, v_report.status, v_report.created_at, v_report.expires_at,
    v_still, v_gone,
    (select count(*) from public.community_report_abuse a
      where a.report_id = v_report.id),
    p_vote;
end;
$$;

-- Signalement d'abus : un par appareil+IP hachés.
-- À 3 signalements distincts, l'alerte est cachée en attente de modération.
create or replace function public.report_community_abuse(
  p_report_id uuid,
  p_device_token text
)
returns table (
  report_id uuid,
  status text,
  abuse_count bigint
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_actor text;
  v_report public.community_reports%rowtype;
  v_count bigint;
begin
  v_actor := public.capnord_actor_hash(p_device_token);
  perform public.capnord_check_rate(v_actor, 'abuse', 20);

  select r.* into v_report
  from public.community_reports r
  where r.id = p_report_id
  for update;
  if not found then
    raise exception 'report_not_found' using errcode = 'P0002';
  end if;

  insert into public.community_report_abuse (report_id, actor_hash)
  values (p_report_id, v_actor)
  on conflict (report_id, actor_hash) do nothing;

  select count(*) into v_count
  from public.community_report_abuse a
  where a.report_id = p_report_id;

  if v_count >= 3 and v_report.status = 'active' then
    update public.community_reports r
    set status = 'pending_review', updated_at = now()
    where r.id = p_report_id
    returning r.* into v_report;
    insert into public.capnord_moderation_log (report_id, actor_user_id, action, note)
    values (p_report_id, null, 'auto_pending_review', '3 signalements abus distincts');
  end if;

  return query select v_report.id, v_report.status, v_count;
end;
$$;

-- Modération réservée à un compte Supabase Auth inscrit dans capnord_team_roles.
create or replace function public.admin_list_community_reports(p_status text default null)
returns table (
  report_id uuid,
  report_type text,
  lat double precision,
  lon double precision,
  description text,
  status text,
  created_at timestamptz,
  expires_at timestamptz,
  still_count bigint,
  gone_count bigint,
  abuse_count bigint
)
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if not public.capnord_is_team() then
    raise exception 'team_only' using errcode = '42501';
  end if;
  return query
  select
    r.id, r.report_type, r.lat, r.lon, r.description, r.status,
    r.created_at, r.expires_at,
    (select count(*) from public.community_report_votes v
      where v.report_id = r.id and v.vote = 'still'),
    (select count(*) from public.community_report_votes v
      where v.report_id = r.id and v.vote = 'gone'),
    (select count(*) from public.community_report_abuse a
      where a.report_id = r.id)
  from public.community_reports r
  where p_status is null or r.status = p_status
  order by r.created_at desc
  limit 200;
end;
$$;

create or replace function public.admin_moderate_community_report(
  p_report_id uuid,
  p_action text,
  p_note text default ''
)
returns table (
  report_id uuid,
  status text,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_report public.community_reports%rowtype;
begin
  if not public.capnord_is_team() then
    raise exception 'team_only' using errcode = '42501';
  end if;
  if p_action not in ('hide','restore','expire') then
    raise exception 'invalid_action' using errcode = '22023';
  end if;

  update public.community_reports r
  set status = case p_action
        when 'hide' then 'hidden'
        when 'restore' then 'active'
        when 'expire' then 'expired'
      end,
      expires_at = case
        when p_action = 'expire' then now()
        when p_action = 'restore' and r.expires_at <= now()
          then now() + public.capnord_report_expiry(r.report_type)
        else r.expires_at
      end,
      updated_at = now()
  where r.id = p_report_id
  returning r.* into v_report;
  if not found then
    raise exception 'report_not_found' using errcode = 'P0002';
  end if;

  insert into public.capnord_moderation_log (report_id, actor_user_id, action, note)
  values (p_report_id, auth.uid(), p_action, left(coalesce(p_note, ''), 300));

  return query select v_report.id, v_report.status, v_report.expires_at;
end;
$$;

-- Nettoyage de conservation, réservé à l'équipe :
-- événements anti-spam > 7 jours, signalements expirés depuis > 30 jours.
create or replace function public.admin_cleanup_community_reports()
returns table (
  deleted_reports bigint,
  deleted_rate_events bigint
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_reports bigint;
  v_events bigint;
begin
  if not public.capnord_is_team() then
    raise exception 'team_only' using errcode = '42501';
  end if;
  delete from public.community_report_rate_events e
  where e.created_at < now() - interval '7 days';
  get diagnostics v_events = row_count;

  delete from public.community_reports r
  where r.expires_at < now() - interval '30 days';
  get diagnostics v_reports = row_count;

  insert into public.capnord_moderation_log (report_id, actor_user_id, action, note)
  values (null, auth.uid(), 'cleanup', 'Rapports et evenements anciens supprimes');

  return query select v_reports, v_events;
end;
$$;

-- Droits minimaux.
revoke all on function public.capnord_distance_m(double precision,double precision,double precision,double precision)
  from public, anon, authenticated;
revoke all on function public.capnord_report_expiry(text)
  from public, anon, authenticated;
revoke all on function public.capnord_actor_hash(text)
  from public, anon, authenticated;
revoke all on function public.capnord_check_rate(text,text,integer)
  from public, anon, authenticated;
revoke all on function public.capnord_is_team()
  from public, anon, authenticated;

revoke all on function public.create_community_report(text,double precision,double precision,text,text)
  from public;
revoke all on function public.list_community_reports(double precision,double precision,integer,integer,text)
  from public;
revoke all on function public.vote_community_report(uuid,text,text)
  from public;
revoke all on function public.report_community_abuse(uuid,text)
  from public;
grant execute on function public.create_community_report(text,double precision,double precision,text,text)
  to anon, authenticated;
grant execute on function public.list_community_reports(double precision,double precision,integer,integer,text)
  to anon, authenticated;
grant execute on function public.vote_community_report(uuid,text,text)
  to anon, authenticated;
grant execute on function public.report_community_abuse(uuid,text)
  to anon, authenticated;

revoke all on function public.admin_list_community_reports(text)
  from public, anon;
revoke all on function public.admin_moderate_community_report(uuid,text,text)
  from public, anon;
revoke all on function public.admin_cleanup_community_reports()
  from public, anon;
grant execute on function public.admin_list_community_reports(text)
  to authenticated;
grant execute on function public.admin_moderate_community_report(uuid,text,text)
  to authenticated;
grant execute on function public.admin_cleanup_community_reports()
  to authenticated;

comment on table public.community_reports is
  'CapNord GPS: alertes routières communautaires temporaires, sans courriel ni suivi continu.';
comment on function public.create_community_report(text,double precision,double precision,text,text) is
  'Crée ou fusionne un signalement actif; expiration selon le type et anti-spam.';
comment on function public.list_community_reports(double precision,double precision,integer,integer,text) is
  'Liste bornée des signalements actifs autour d''un point; le centre n''est pas enregistré.';

select 'CapNord GPS signalements prets' as resultat;
