-- 관리자 암호는 별도로 비공개 테이블에 설정합니다. 이 파일에는 암호가 없습니다.
create schema if not exists egam_intro_admin_private;
revoke all on schema egam_intro_admin_private from public, anon, authenticated;

create table if not exists egam_intro_admin_private.settings (
  id boolean primary key default true check (id),
  password_hash text not null,
  failures integer not null default 0,
  locked_until timestamptz
);
create table if not exists egam_intro_admin_private.sessions (
  token_hash text primary key,
  expires_at timestamptz not null
);
revoke all on all tables in schema egam_intro_admin_private from public, anon, authenticated;

create or replace function public.egam_intro_admin_login(p_password text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_settings egam_intro_admin_private.settings%rowtype;
  v_token text;
begin
  select * into v_settings from egam_intro_admin_private.settings where id = true for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_configured'); end if;
  if v_settings.locked_until > clock_timestamp() then
    return jsonb_build_object('ok', false, 'error', 'locked');
  end if;
  if p_password is null or length(p_password) > 128 or extensions.crypt(p_password, v_settings.password_hash) <> v_settings.password_hash then
    update egam_intro_admin_private.settings
    set failures = case when failures + 1 >= 5 then 0 else failures + 1 end,
        locked_until = case when failures + 1 >= 5 then clock_timestamp() + interval '60 seconds' else null end
    where id = true;
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;
  update egam_intro_admin_private.settings set failures = 0, locked_until = null where id = true;
  delete from egam_intro_admin_private.sessions where expires_at < clock_timestamp();
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into egam_intro_admin_private.sessions(token_hash, expires_at)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), clock_timestamp() + interval '10 minutes');
  return jsonb_build_object('ok', true, 'token', v_token);
end;
$$;

create or replace function public.egam_intro_admin_reset(p_token text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_hash text;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then return jsonb_build_object('ok', false); end if;
  v_hash := encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  delete from egam_intro_admin_private.sessions where token_hash = v_hash and expires_at > clock_timestamp();
  if not found then return jsonb_build_object('ok', false); end if;
  perform id from public.egam_intro_rooms order by id for update;
  -- PostgREST requires a WHERE clause; every participant belongs to rooms 1–8.
  delete from public.egam_intro_participants where room_id between 1 and 8;
  update public.egam_intro_rooms
  set ready = false, team_name = null, reset_version = reset_version + 1
  where id between 1 and 8;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.egam_intro_admin_login(text) from public, anon, authenticated;
revoke all on function public.egam_intro_admin_reset(text) from public, anon, authenticated;
grant execute on function public.egam_intro_admin_login(text) to anon, authenticated;
grant execute on function public.egam_intro_admin_reset(text) to anon, authenticated;
notify pgrst, 'reload schema';
