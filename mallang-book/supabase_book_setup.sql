-- ============================================================
-- 말랑학개론 · 부스 예약 — Supabase 설정 SQL
-- Supabase 대시보드 → SQL Editor 에 통째로 붙여넣고 Run ▶
-- ------------------------------------------------------------
-- 만드는 것
--   1) public.mallang_reservations  테이블 (party_size = 대표 1인 예약 인원, 기본 1)
--   2) mallang_reserve()  : sum(party_size) + p_party_size <= p_capacity 원자적 예약 RPC
--   3) mallang_cancel()   : 본인 확인 후 취소하는 RPC
--   4) mallang_admin_delete() : 운영진 화면 "예약 삭제(노쇼 정리)" RPC
--   5) RLS 정책 : 누구나 읽기(select)만 가능, 쓰기는 RPC 로만
--
-- ※ 여기서는 슬롯 목록·정원을 코드의 p_capacity(기본 12)로 받아요.
--   config.js 에서 정원/타임을 바꾸면 사이트가 새 값을 그대로 보내요.
-- ※ 대표 1인이 팀 전체를 예약할 수 있도록 한 건에 party_size(1~12명)를 저장하고,
--   정원 계산은 예약 건수가 아니라 sum(party_size) 기준으로 해요.
-- ※ adminPin 은 config.js(공개 파일) 안의 화면 잠금용 PIN 이에요.
--   완전한 인증이 필요하면 Supabase Auth 를 따로 붙이면 되지만,
--   학교 부스(타임별 정원 12~14명 × 9타임 = 111자리) 규모에는 이 구조로 충분해요.
-- ※ 처음부터 다시 만들려면:
--   drop table if exists public.mallang_reservations cascade;
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 1) 예약 테이블
-- ------------------------------------------------------------
create table if not exists public.mallang_reservations (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  slot text not null,
  student text not null,
  phone text not null,
  party_size integer not null default 1,
  created_at timestamptz not null default now(),
  constraint mallang_reservations_slot_check check (char_length(slot) between 4 and 5),
  constraint mallang_reservations_student_check check (char_length(student) between 1 and 40),
  constraint mallang_reservations_phone_check check (phone ~ '^[0-9]{10,11}$'),
  constraint mallang_reservations_party_size_check check (party_size >= 1 and party_size <= 12)
);

-- 기존에 만들어 둔 테이블이 있어도 party_size 컬럼과 체크 제약이 자동으로 붙게
-- (이미 있던 예약은 default 1명으로 채워져요)
alter table public.mallang_reservations
  add column if not exists party_size integer not null default 1;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'mallang_reservations_party_size_check'
      and conrelid = 'public.mallang_reservations'::regclass
  ) then
    alter table public.mallang_reservations
      add constraint mallang_reservations_party_size_check
      check (party_size >= 1 and party_size <= 12);
  end if;
end $$;

create index if not exists mallang_reservations_slot_idx
  on public.mallang_reservations (slot);

create index if not exists mallang_reservations_created_idx
  on public.mallang_reservations (created_at);

-- ------------------------------------------------------------
-- 2) RLS + 권한 (읽기는 공개, 쓰기는 아래 RPC 로만)
-- ------------------------------------------------------------
alter table public.mallang_reservations enable row level security;

drop policy if exists mallang_reservations_public_read on public.mallang_reservations;
create policy mallang_reservations_public_read
  on public.mallang_reservations
  for select
  using (true);

revoke insert, update, delete, truncate on public.mallang_reservations from anon, authenticated;
grant select on public.mallang_reservations to anon, authenticated;

-- ------------------------------------------------------------
-- 3) 예약 RPC — 정원 초과 방지 (atomic)
--    같은 타임끼리 advisory lock 으로 직렬화한 뒤
--    "sum(party_size) + p_party_size <= p_capacity" 를 확인하고
--    자리가 있으면 예약 1건(party_size 포함)을 넣고 그 행을 jsonb 로 돌려줘요.
--    오류 메시지(HTTP 400):
--      SLOT_FULL  → 정원(12명) 초과
--      DUPLICATE  → 같은 타임에 같은 학번·이름 또는 전화번호로 이미 예약
--      INVALID    → 입력값 형식 오류 (party_size 1~12 범위 포함)
-- ------------------------------------------------------------
-- (예전 4인자 버전이 남아 있으면 함수 오버로드가 생기므로 먼저 정리)
drop function if exists public.mallang_reserve(text, text, text, int);

create or replace function public.mallang_reserve(
  p_slot text,
  p_student text,
  p_phone text,
  p_capacity int default 12,
  p_party_size int default 1
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_slot text;
  v_student text;
  v_phone text;
  v_capacity int;
  v_party int;
  v_used int;
  v_code text;
  v_row public.mallang_reservations;
  v_try int := 0;
begin
  v_slot := btrim(coalesce(p_slot, ''));
  v_student := regexp_replace(btrim(coalesce(p_student, '')), '[[:space:]]+', ' ', 'g');
  v_phone := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_capacity := greatest(coalesce(p_capacity, 12), 1);
  v_party := coalesce(p_party_size, 1);

  if v_slot !~ '^[0-9]{2}:[0-9]{2}$'
     or char_length(v_student) < 1
     or char_length(v_student) > 40
     or v_phone !~ '^[0-9]{10,11}$'
     or v_party < 1
     or v_party > 12 then
    raise exception 'INVALID';
  end if;

  -- 같은 타임 예약은 한 줄로 세워서 정원 확인과 insert 사이에 끼어들지 못하게 함
  perform pg_advisory_xact_lock(hashtext('mallang_reserve:' || v_slot));

  if exists (
    select 1
    from public.mallang_reservations r
    where r.slot = v_slot
      and (r.student = v_student or r.phone = v_phone)
  ) then
    raise exception 'DUPLICATE';
  end if;

  select coalesce(sum(r.party_size), 0) into v_used
  from public.mallang_reservations r
  where r.slot = v_slot;

  if v_used + v_party > v_capacity then
    raise exception 'SLOT_FULL';
  end if;

  loop
    v_code := 'ML-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    exit when not exists (select 1 from public.mallang_reservations r where r.code = v_code);
    v_try := v_try + 1;
    if v_try > 5 then
      raise exception 'CODE_RETRY';
    end if;
  end loop;

  insert into public.mallang_reservations (code, slot, student, phone, party_size)
  values (v_code, v_slot, v_student, v_phone, v_party)
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.mallang_reserve(text, text, text, int, int) from public;
grant execute on function public.mallang_reserve(text, text, text, int, int) to anon, authenticated;

-- ------------------------------------------------------------
-- 4) 취소 RPC — 본인 확인(학번·이름 또는 전화번호가 일치할 때만)
-- ------------------------------------------------------------
create or replace function public.mallang_cancel(
  p_id uuid,
  p_match text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_match text;
  v_name text;
  v_phone text;
  v_deleted int;
begin
  v_match := btrim(coalesce(p_match, ''));
  v_name := regexp_replace(v_match, '[[:space:]]+', ' ', 'g');
  v_phone := regexp_replace(v_match, '[^0-9]', '', 'g');

  delete from public.mallang_reservations r
  where r.id = p_id
    and (
      r.student = v_name
      or (char_length(v_phone) between 10 and 11 and r.phone = v_phone)
    );

  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

revoke all on function public.mallang_cancel(uuid, text) from public;
grant execute on function public.mallang_cancel(uuid, text) to anon, authenticated;

-- ------------------------------------------------------------
-- 5) 운영진 삭제 RPC — 노쇼 정리용
-- ------------------------------------------------------------
create or replace function public.mallang_admin_delete(
  p_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  delete from public.mallang_reservations r
  where r.id = p_id;

  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

revoke all on function public.mallang_admin_delete(uuid) from public;
grant execute on function public.mallang_admin_delete(uuid) to anon, authenticated;

-- PostgREST 스키마 캐시 새로고침 (RPC 가 바로 보이게)
notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 확인용 (선택): SQL Editor 에서 아래를 실행해 보면 돼요.
--   select slot, sum(party_size) as used, count(*) as bookings from public.mallang_reservations group by slot order by slot;
--   select * from public.mallang_reservations order by created_at desc limit 20;
-- 테스트 예약 1건(정리하려면 맨 아래 delete):
--   select public.mallang_reserve('10:40', '20101 오시온', '01012345678', 12, 3);
--   delete from public.mallang_reservations where student = '20101 오시온';
-- ------------------------------------------------------------
