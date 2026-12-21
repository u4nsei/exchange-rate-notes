-- ============================================================
-- 말랑학개론 · 말랑이 자랑 게시판 — Supabase 설정 SQL
-- ------------------------------------------------------------
-- 사용법
--   1. supabase.com 에서 새 프로젝트를 만들어요. (Free 플랜 · Northeast Asia (Seoul))
--   2. Supabase 대시보드 → SQL Editor → New query 에 이 파일 전체를 붙여넣고 Run!
--   3. Project Settings → API Keys 의 Publishable key 를
--      mallang/config.js 의 supabaseAnonKey 에 붙여넣으면 끝!
--      (supabaseUrl 은 https://<프로젝트ref>.supabase.co)
--   (여러 번 실행해도 안전하게 작성돼 있어요)
-- ============================================================

-- 1) 게시글 테이블 ------------------------------------------------
create table if not exists public.mallang_posts (
  id           uuid primary key default gen_random_uuid(),
  image_path   text not null,              -- Storage 'mallang-photos' 버킷 안 사진 경로 (예: 3f2c...jpg)
  author       text,                       -- 학번·이름 (예: 20101 오시온) — 선택
  mallang_name text,                       -- 말랑이 이름 (예: 민트 찹쌀떡, 꾹꾹이) — 선택
  caption      text,                       -- 한줄 소개 — 선택
  likes        integer not null default 0, -- 하트(좋아요) 수
  created_at   timestamptz not null default now()
);

create index if not exists mallang_posts_created_at_idx on public.mallang_posts (created_at desc);
create index if not exists mallang_posts_likes_idx      on public.mallang_posts (likes desc);

-- anon(브라우저) 롤에 읽기·올리기 권한 부여 (RLS 정책과 함께 동작)
grant select, insert on public.mallang_posts to anon, authenticated;

-- 2) 행 수준 보안(RLS) --------------------------------------------
-- 누구나 읽기(select) + 누구나 올리기(insert)만 허용.
-- 수정(update)·삭제(delete)는 기본 차단이라 아무나 남의 글을 못 바꿔요.
-- (좋아요 증가는 아래 mallang_like() 함수 하나로만 가능!)
alter table public.mallang_posts enable row level security;

drop policy if exists "mallang_posts public read" on public.mallang_posts;
drop policy if exists mallang_posts_public_read on public.mallang_posts;
create policy mallang_posts_public_read
  on public.mallang_posts for select
  using (true);

drop policy if exists "mallang_posts public insert" on public.mallang_posts;
drop policy if exists mallang_posts_public_insert on public.mallang_posts;
create policy mallang_posts_public_insert
  on public.mallang_posts for insert
  with check (
    char_length(coalesce(author, ''))          <= 30
    and char_length(coalesce(mallang_name, '')) <= 30
    and char_length(coalesce(caption, ''))     <= 80
    and coalesce(likes, 0) = 0                 -- 올릴 때 likes 를 조작하지 못하게 0 고정
    and char_length(coalesce(image_path, '')) between 1 and 200
  );

-- 3) 하트(좋아요) +1 함수 ------------------------------------------
-- update 정책 없이도 "1만 증가"시키는 안전한 RPC 함수예요.
-- 앱은 POST {supabaseUrl}/rest/v1/rpc/mallang_like  body: {"post_id": "..."}
create or replace function public.mallang_like(post_id uuid)
returns integer
language sql
security definer
set search_path = public
as $$
  update public.mallang_posts
     set likes = likes + 1
   where id = post_id
  returning likes;
$$;

revoke all on function public.mallang_like(uuid) from public;
grant execute on function public.mallang_like(uuid) to anon, authenticated;

-- 4) Storage 버킷 'mallang-photos' (public) ------------------------
-- 사진 업로드 최대 5MB, JPEG·PNG·WebP 만 허용 (앱에서 1200px·JPEG 0.8 로 줄여 올려요)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('mallang-photos', 'mallang-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 공개 URL(/storage/v1/object/public/mallang-photos/...) 로 사진을 읽고,
-- 업로드(insert) 시 반환되는 행을 읽으려면 select 정책이 함께 있어야 해요.
-- (대시보드에 "버킷 파일 목록 열람 가능" 안내가 뜨지만, 사진 주소는 어차피 공개 게시판용이에요)
drop policy if exists "mallang-photos public read" on storage.objects;
drop policy if exists mallang_photos_public_read on storage.objects;
create policy mallang_photos_public_read
  on storage.objects for select
  using (bucket_id = 'mallang-photos');

drop policy if exists "mallang-photos public upload" on storage.objects;
drop policy if exists mallang_photos_public_upload on storage.objects;
create policy mallang_photos_public_upload
  on storage.objects for insert
  with check (bucket_id = 'mallang-photos');

-- 5) (선택) 관리자 삭제 --------------------------------------------
-- ■ 가장 안전한 방법: Supabase 대시보드에서 직접 지우기
--     · 글 삭제   : Table Editor → mallang_posts → 해당 행 삭제
--     · 사진 삭제 : Storage → mallang-photos → 해당 파일 삭제
--
-- ■ 앱 안의 삭제 버튼(config.js 의 adminPin)까지 쓰고 싶다면
--   부스 운영 중에만 아래 두 정책을 켰다가 행사가 끝나면 다시 drop 하세요.
--   (publishable 키는 공개돼 있어서, 정책이 켜져 있는 동안에는 키를 아는 사람이 지울 수 있어요.
--    그래서 평소에는 꺼 두는 걸 추천!)
--
-- drop policy if exists "mallang_posts temp admin delete" on public.mallang_posts;
-- create policy "mallang_posts temp admin delete"
--   on public.mallang_posts for delete using (true);
--
-- drop policy if exists "mallang-photos temp admin delete" on storage.objects;
-- create policy "mallang-photos temp admin delete"
--   on storage.objects for delete using (bucket_id = 'mallang-photos');
--
-- 행사 후 정리:
--   drop policy if exists "mallang_posts temp admin delete" on public.mallang_posts;
--   drop policy if exists "mallang-photos temp admin delete" on storage.objects;
