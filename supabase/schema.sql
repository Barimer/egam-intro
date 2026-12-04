-- 이감 홈커밍: Supabase SQL Editor에서 한 번 실행하세요.
-- 참가자 원본 테이블은 직접 공개하지 않고, 아래 함수만 공개합니다.

create table if not exists public.egam_intro_rooms (
  id integer primary key check (id between 1 and 8),
  ready boolean not null default false,
  team_name text
);

-- 전체 방 초기화 때만 함께 증가합니다. 기존 참가 정보는 0회차로 이어받습니다.
alter table public.egam_intro_rooms
  add column if not exists reset_version integer not null default 0;

create table if not exists public.egam_intro_participants (
  id uuid primary key default gen_random_uuid(),
  room_id integer not null references public.egam_intro_rooms(id),
  token_hash text not null unique,
  name text not null check (char_length(name) between 1 and 20),
  role text check (role in ('leader', 'member', 'mafia')),
  joined_at timestamptz not null default clock_timestamp()
);

create index if not exists egam_intro_participants_room_idx
  on public.egam_intro_participants(room_id, joined_at);

insert into public.egam_intro_rooms(id)
select generate_series(1, 8)
on conflict (id) do nothing;

alter table public.egam_intro_rooms enable row level security;
alter table public.egam_intro_participants enable row level security;
revoke all on public.egam_intro_rooms, public.egam_intro_participants from public, anon, authenticated;

-- 실제 미션 내용은 비공개 테이블에 별도로 입력합니다.
create schema if not exists egam_intro_private;
revoke all on schema egam_intro_private from public, anon, authenticated;
create table if not exists egam_intro_private.mafia_missions (
  position integer primary key,
  mission text not null
);
alter table egam_intro_private.mafia_missions add column if not exists highlight text;
alter table egam_intro_private.mafia_missions enable row level security;
revoke all on egam_intro_private.mafia_missions from public, anon, authenticated;

create or replace function public.egam_intro_list_rooms()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'reset_version', r.reset_version,
    'count', (select count(*) from public.egam_intro_participants p where p.room_id = r.id),
    'ready', r.ready
  ) order by r.id), '[]'::jsonb)
  from public.egam_intro_rooms r;
$$;

create or replace function public.egam_intro_my_room(p_token text)
returns integer
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_room_id integer;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid_token';
  end if;
  select room_id into v_room_id from public.egam_intro_participants
  where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  return v_room_id;
end;
$$;

create or replace function public.egam_intro_room_state(p_room_id integer, p_token text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_me public.egam_intro_participants%rowtype;
  v_room public.egam_intro_rooms%rowtype;
  v_members jsonb;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid_token';
  end if;
  select * into v_room from public.egam_intro_rooms where id = p_room_id;
  select * into v_me from public.egam_intro_participants
  where room_id = p_room_id and token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found then
    return jsonb_build_object('member', false, 'reset_version', v_room.reset_version);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'name', p.name,
    'is_me', p.id = v_me.id
  ) order by p.joined_at, p.id), '[]'::jsonb)
  into v_members from public.egam_intro_participants p where p.room_id = p_room_id;

  return jsonb_build_object(
    'member', true, 'id', v_room.id, 'ready', v_room.ready, 'reset_version', v_room.reset_version,
    'team_name', v_room.team_name, 'members', v_members,
    'role', case when v_room.ready then v_me.role else null end
  ) || case when v_room.ready and v_me.role = 'mafia' then jsonb_build_object(
    'missions', (select coalesce(jsonb_agg(m.mission order by m.position), '[]'::jsonb)
      from egam_intro_private.mafia_missions m),
    'mission_highlights', (select coalesce(jsonb_agg(m.highlight order by m.position), '[]'::jsonb)
      from egam_intro_private.mafia_missions m)
  ) else '{}'::jsonb end;
end;
$$;

create or replace function public.egam_intro_join_room(p_room_id integer, p_token text, p_name text, p_reset_version integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_existing integer;
  v_count integer;
  v_hash text;
  v_reset_version integer;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid_token';
  end if;
  if p_room_id is null or p_room_id not between 1 and 8 then
    raise exception 'invalid_room';
  end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 20 or p_name ~ '[[:cntrl:]]' then
    raise exception 'invalid_name';
  end if;
  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');

  -- 같은 방의 입장·퇴장은 직렬화되어 동시에 눌러도 정원을 넘지 않습니다.
  select reset_version into strict v_reset_version from public.egam_intro_rooms where id = p_room_id for update;
  if p_reset_version is distinct from v_reset_version then raise exception 'registration_reset'; end if;
  select room_id into v_existing from public.egam_intro_participants where token_hash = v_hash;
  if v_existing is not null then
    if v_existing <> p_room_id then raise exception 'already_in_room'; end if;
    return public.egam_intro_room_state(p_room_id, p_token);
  end if;
  select count(*) into v_count from public.egam_intro_participants where room_id = p_room_id;
  if v_count >= 4 then raise exception 'room_full'; end if;

  insert into public.egam_intro_participants(room_id, token_hash, name)
  values (p_room_id, v_hash, btrim(p_name));

  if v_count = 3 then
    with shuffled as (
      select id, row_number() over (order by gen_random_uuid()) as position
      from public.egam_intro_participants where room_id = p_room_id
    )
    update public.egam_intro_participants p
    set role = case when s.position = 1 then 'leader' when s.position = 4 then 'mafia' else 'member' end
    from shuffled s where p.id = s.id;
    update public.egam_intro_rooms set ready = true where id = p_room_id;
  end if;
  return public.egam_intro_room_state(p_room_id, p_token);
exception when unique_violation then
  -- 한 기기에서 서로 다른 방에 동시에 입장하는 경우도 한 자리만 허용합니다.
  raise exception 'already_in_room';
end;
$$;

-- 배포 전에 열린 탭에서도 전체 초기화 후에는 이전 이름으로 입장할 수 없습니다.
create or replace function public.egam_intro_join_room(p_room_id integer, p_token text, p_name text)
returns jsonb language sql security invoker set search_path = ''
as $$ select public.egam_intro_join_room(p_room_id, p_token, p_name, 0); $$;

create or replace function public.egam_intro_leave_room(p_room_id integer, p_token text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_ready boolean;
  v_deleted integer;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception 'invalid_token'; end if;
  select ready into v_ready from public.egam_intro_rooms where id = p_room_id for update;
  if not found then raise exception 'invalid_room'; end if;
  delete from public.egam_intro_participants
  where room_id = p_room_id and token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  get diagnostics v_deleted = row_count;
  if v_deleted = 0 then return false; end if;
  if v_ready then
    -- 완성된 방에서 취소하면 기존 역할과 팀명을 지우고 남은 사람들을 다시 대기시킵니다.
    update public.egam_intro_participants set role = null where room_id = p_room_id;
    update public.egam_intro_rooms set ready = false, team_name = null where id = p_room_id;
  end if;
  return true;
end;
$$;

create or replace function public.egam_intro_set_team_name(p_room_id integer, p_token text, p_team_name text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_ready boolean;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception 'invalid_token'; end if;
  if p_team_name is null or char_length(btrim(p_team_name)) not between 1 and 30 or p_team_name ~ '[[:cntrl:]]' then
    raise exception 'invalid_team_name';
  end if;
  select ready into v_ready from public.egam_intro_rooms where id = p_room_id for update;
  if not found or not v_ready then raise exception 'room_not_ready'; end if;
  select role into v_role from public.egam_intro_participants
  where room_id = p_room_id and token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if v_role is distinct from 'leader' then raise exception 'leader_only'; end if;
  update public.egam_intro_rooms set team_name = btrim(p_team_name) where id = p_room_id;
  return public.egam_intro_room_state(p_room_id, p_token);
end;
$$;

revoke all on function public.egam_intro_list_rooms() from public, anon, authenticated;
revoke all on function public.egam_intro_my_room(text) from public, anon, authenticated;
revoke all on function public.egam_intro_room_state(integer, text) from public, anon, authenticated;
revoke all on function public.egam_intro_join_room(integer, text, text) from public, anon, authenticated;
revoke all on function public.egam_intro_join_room(integer, text, text, integer) from public, anon, authenticated;
revoke all on function public.egam_intro_leave_room(integer, text) from public, anon, authenticated;
revoke all on function public.egam_intro_set_team_name(integer, text, text) from public, anon, authenticated;
grant execute on function public.egam_intro_list_rooms() to anon, authenticated;
grant execute on function public.egam_intro_my_room(text) to anon, authenticated;
grant execute on function public.egam_intro_room_state(integer, text) to anon, authenticated;
grant execute on function public.egam_intro_join_room(integer, text, text) to anon, authenticated;
grant execute on function public.egam_intro_join_room(integer, text, text, integer) to anon, authenticated;
grant execute on function public.egam_intro_leave_room(integer, text) to anon, authenticated;
grant execute on function public.egam_intro_set_team_name(integer, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
