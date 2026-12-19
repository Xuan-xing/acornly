-- 栗事 · Acornly — Route A (Supabase) PostgreSQL Schema + Atomic Sync RPCs
-- Deploy in Supabase SQL Editor, and create a private Storage bucket named `acornly-media`.

create table if not exists public.acornly_ops (
  cursor bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  space_id text not null default 'default',
  op_id text not null,
  device_id text not null,
  kind text not null,
  entity_id text,
  base_rev integer not null default 0,
  op_at timestamptz not null default now(),
  payload jsonb not null default '{}'::jsonb,
  unique (user_id, space_id, op_id)
);

create table if not exists public.acornly_events (
  user_id uuid not null references auth.users(id) on delete cascade,
  space_id text not null default 'default',
  event_id text not null,
  rev integer not null default 1,
  title text not null,
  details text not null default '',
  important boolean not null default false,
  due text not null default '',
  days integer not null default 3,
  tags jsonb not null default '[]'::jsonb,
  changes jsonb not null default '[]'::jsonb,
  trashed_at timestamptz,
  completion jsonb,
  photo_ref jsonb,
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, space_id, event_id)
);

-- Clean up any legacy JSONB 'null' literals stored as non-NULL SQL values
update public.acornly_events set completion = null where completion = 'null'::jsonb;
update public.acornly_events set photo_ref = null where photo_ref = 'null'::jsonb;

create table if not exists public.acornly_pet (
  user_id uuid not null references auth.users(id) on delete cascade,
  space_id text not null default 'default',
  feeds integer not null default 0,
  exchanges integer not null default 0,
  name text not null default '',
  fur text not null default 'cream',
  face text not null default 'happy',
  outfit text not null default 'plain',
  portrait_ref jsonb,
  language text,
  updated_at timestamptz not null default now(),
  primary key (user_id, space_id)
);

alter table public.acornly_ops enable row level security;
alter table public.acornly_events enable row level security;
alter table public.acornly_pet enable row level security;

drop policy if exists "owner_ops" on public.acornly_ops;
create policy "owner_ops" on public.acornly_ops
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "owner_events" on public.acornly_events;
create policy "owner_events" on public.acornly_events
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "owner_pet" on public.acornly_pet;
create policy "owner_pet" on public.acornly_pet
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.acornly_ops, public.acornly_events, public.acornly_pet to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Private Storage bucket + RLS policies for SHA-256 content-addressed photos
insert into storage.buckets (id, name, public)
values ('acornly-media', 'acornly-media', false)
on conflict (id) do nothing;

drop policy if exists "acornly_media_owner_all" on storage.objects;
create policy "acornly_media_owner_all" on storage.objects
  for all to authenticated
  using (bucket_id = 'acornly-media' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'acornly-media' and (storage.foldername(name))[1] = auth.uid()::text);

-- Atomic cursor pull RPC
create or replace function public.acornly_pull_ops(p_space text, p_since bigint default 0)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_entries jsonb;
  v_cursor bigint;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'cursor', cursor,
    'op', jsonb_build_object(
      'opId', op_id, 'deviceId', device_id, 'kind', kind,
      'entityId', entity_id, 'baseRev', base_rev, 'at', op_at, 'payload', payload
    )
  ) order by cursor asc), '[]'::jsonb),
  coalesce(max(cursor), p_since)
  into v_entries, v_cursor
  from public.acornly_ops
  where user_id = auth.uid() and space_id = p_space and cursor > p_since;

  return jsonb_build_object('entries', v_entries, 'cursor', v_cursor);
end;
$$;

-- Atomic push RPC with idempotency, tombstones, reschedule conflict detection, and non-negative acorn ledger
create or replace function public.acornly_push_ops(p_space text, p_device_id text, p_ops jsonb)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_uid uuid := auth.uid();
  v_op jsonb;
  v_results jsonb := '[]'::jsonb;
  v_op_id text;
  v_kind text;
  v_entity_id text;
  v_base_rev integer;
  v_payload jsonb;
  v_ev public.acornly_events%rowtype;
  v_pet public.acornly_pet%rowtype;
  v_full integer;
  v_frags integer;
  v_cursor bigint;
begin
  insert into public.acornly_pet (user_id, space_id) values (v_uid, p_space) on conflict do nothing;
  perform pg_advisory_xact_lock(hashtext(v_uid::text || ':' || p_space));

  for v_op in select * from jsonb_array_elements(p_ops) loop
    v_op_id := v_op->>'opId';
    v_kind := v_op->>'kind';
    v_entity_id := v_op->>'entityId';
    v_base_rev := coalesce((v_op->>'baseRev')::integer, 0);
    v_payload := coalesce(v_op->'payload', '{}'::jsonb);

    if exists (select 1 from public.acornly_ops where user_id = v_uid and space_id = p_space and op_id = v_op_id) then
      v_results := v_results || jsonb_build_array(jsonb_build_object('opId', v_op_id, 'status', 'duplicate'));
      continue;
    end if;

    if v_kind = 'event.create' then
      select * into v_ev from public.acornly_events where user_id = v_uid and space_id = p_space and event_id = v_entity_id;
      if found and v_ev.deleted_at is not null then
        v_results := v_results || jsonb_build_array(jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'deleted'));
        continue;
      end if;
      insert into public.acornly_events (user_id, space_id, event_id, rev, title, details, important, due, days, tags, changes, trashed_at, completion, photo_ref)
      values (v_uid, p_space, v_entity_id, 1, v_payload->>'title', coalesce(v_payload->>'details',''), coalesce((v_payload->>'important')::boolean,false),
              coalesce(v_payload->>'due',''), coalesce((v_payload->>'days')::integer,3), coalesce(v_payload->'tags','[]'::jsonb),
              coalesce(v_payload->'changes','[]'::jsonb), nullif(v_payload->>'trashedAt','')::timestamptz,
              nullif(v_payload->'completion', 'null'::jsonb), nullif(v_payload->'photoRef', 'null'::jsonb))
      on conflict do nothing;
    elsif v_kind = 'event.update' then
      select * into v_ev from public.acornly_events where user_id = v_uid and space_id = p_space and event_id = v_entity_id;
      if not found or v_ev.deleted_at is not null then
        v_results := v_results || jsonb_build_array(jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'deleted'));
        continue;
      end if;
      if ((v_payload ? 'due' and v_payload->>'due' <> v_ev.due) or (v_payload ? 'days' and (v_payload->>'days')::integer <> v_ev.days))
         and v_base_rev < v_ev.rev and coalesce((v_payload->>'forceResolve')::boolean, false) = false then
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'opId', v_op_id, 'status', 'conflict', 'reason', 'rescheduleConflict',
          'conflict', jsonb_build_object(
            'id', 'conflict-' || v_op_id, 'kind', 'reschedule', 'eventId', v_entity_id, 'title', v_ev.title,
            'opId', v_op_id, 'baseRev', v_base_rev, 'currentRev', v_ev.rev,
            'remote', jsonb_build_object('due', v_ev.due, 'days', v_ev.days),
            'local', jsonb_build_object('due', coalesce(v_payload->>'due', v_ev.due), 'days', coalesce((v_payload->>'days')::integer, v_ev.days))
          )
        ));
        continue;
      end if;
      update public.acornly_events set
        title = coalesce(v_payload->>'title', title),
        details = coalesce(v_payload->>'details', details),
        important = coalesce((v_payload->>'important')::boolean, important),
        due = coalesce(v_payload->>'due', due),
        days = coalesce((v_payload->>'days')::integer, days),
        tags = coalesce(v_payload->'tags', tags),
        rev = rev + 1, updated_at = now()
      where user_id = v_uid and space_id = p_space and event_id = v_entity_id;
    elsif v_kind = 'event.complete' then
      select * into v_ev from public.acornly_events where user_id = v_uid and space_id = p_space and event_id = v_entity_id;
      if not found or v_ev.deleted_at is not null then
        v_results := v_results || jsonb_build_array(jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'deleted'));
        continue;
      end if;
      if v_ev.completion is not null and jsonb_typeof(v_ev.completion) = 'object' then
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'opId', v_op_id, 'status', 'rejected', 'reason', 'alreadyCompleted',
          'conflict', case when v_payload->'photoRef' is not null and jsonb_typeof(v_payload->'photoRef') = 'object' then jsonb_build_object(
            'id', 'photo-' || v_op_id, 'kind', 'duplicateCompletionPhoto', 'eventId', v_entity_id,
            'title', v_ev.title, 'opId', v_op_id, 'photoRef', v_payload->'photoRef'
          ) else null end
        ));
        continue;
      end if;
      update public.acornly_events set
        completion = nullif(v_payload->'completion', 'null'::jsonb),
        photo_ref = coalesce(nullif(v_payload->'photoRef', 'null'::jsonb), photo_ref),
        rev = rev + 1
      where user_id = v_uid and space_id = p_space and event_id = v_entity_id;
    elsif v_kind = 'event.delete' then
      select * into v_ev from public.acornly_events where user_id = v_uid and space_id = p_space and event_id = v_entity_id;
      if found and v_ev.completion is not null and jsonb_typeof(v_ev.completion) = 'object' then
        v_results := v_results || jsonb_build_array(jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'completedProtected'));
        continue;
      end if;
      update public.acornly_events set deleted_at = now(), rev = rev + 1
      where user_id = v_uid and space_id = p_space and event_id = v_entity_id;
    elsif v_kind in ('pet.feed', 'pet.exchange') then
      select * into v_pet from public.acornly_pet where user_id = v_uid and space_id = p_space;
      select
        count(*) filter (where completion is not null and jsonb_typeof(completion) = 'object' and completion->>'reward' = 'food'),
        count(*) filter (where completion is not null and jsonb_typeof(completion) = 'object' and completion->>'reward' = 'fragment')
      into v_full, v_frags
      from public.acornly_events where user_id = v_uid and space_id = p_space and deleted_at is null;
      if v_kind = 'pet.feed' and (v_full + v_pet.exchanges - v_pet.feeds) < 1 then
        v_results := v_results || jsonb_build_array(jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'needFood'));
        continue;
      end if;
      if v_kind = 'pet.exchange' and (v_frags - v_pet.exchanges * 5) < 5 then
        v_results := v_results || jsonb_build_array(jsonb_build_object('opId', v_op_id, 'status', 'rejected', 'reason', 'needFragments'));
        continue;
      end if;
      update public.acornly_pet set
        feeds = feeds + case when v_kind = 'pet.feed' then 1 else 0 end,
        exchanges = exchanges + case when v_kind = 'pet.exchange' then 1 else 0 end,
        updated_at = now()
      where user_id = v_uid and space_id = p_space;
    end if;

    insert into public.acornly_ops (user_id, space_id, op_id, device_id, kind, entity_id, base_rev, payload)
    values (v_uid, p_space, v_op_id, p_device_id, v_kind, v_entity_id, v_base_rev, v_payload)
    returning cursor into v_cursor;

    v_results := v_results || jsonb_build_array(jsonb_build_object('opId', v_op_id, 'status', 'accepted', 'cursor', v_cursor));
  end loop;

  return jsonb_build_object('results', v_results, 'cursor', coalesce(v_cursor, 0));
end;
$$;

grant execute on function public.acornly_pull_ops(text, bigint) to authenticated;
grant execute on function public.acornly_push_ops(text, text, jsonb) to authenticated;
