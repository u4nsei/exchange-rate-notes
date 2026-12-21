/*
 * 말랑학개론 · 말랑이 자랑 게시판 설정
 * ------------------------------------------------------------
 * 1) supabaseUrl / supabaseAnonKey 를 비워 두면 "미리보기(로컬) 모드"로 동작해요.
 *    - 올린 사진이 이 기기의 localStorage 에만 저장돼서 UX 전체를 먼저 체험할 수 있어요.
 *    - 상단에 "미리보기 중" 안내 띠가 표시돼요.
 *
 * 2) Supabase 를 연결하면 즉시 "실시간 공유 모드"로 바뀌어요.
 *    a. https://supabase.com 에서 새 프로젝트를 만들어요.
 *    b. SQL Editor 에 supabase_setup.sql 내용을 통째로 붙여넣고 Run!
 *    c. Project Settings → API Keys 에서 Publishable key 를 복사해 아래에 붙여넣어요.
 *       (supabaseUrl 은 https://<프로젝트ref>.supabase.co)
 *    (SDK 없이 순수 fetch 로 Storage 업로드 + Postgres REST 조회·좋아요를 호출해요)
 *
 * 3) adminPin (선택)
 *    - 부스 운영진용 "삭제" 버튼을 쓰고 싶을 때만 4~6자리 숫자를 넣어 주세요.
 *    - 비워 두면 페이지에 관리자 버튼이 아예 보이지 않아요.
 *    - 삭제 정책(RLS) 설정 방법은 supabase_setup.sql 맨 아래 주석을 확인하세요.
 *      (가장 안전한 삭제는 Supabase 대시보드에서 직접 지우는 것이에요!)
 */
window.MALLANG_CONFIG = {
  supabaseUrl: "https://kpwfslawtleiugcsndyo.supabase.co",
  supabaseAnonKey: "sb_publishable_ghZz7mq0B_GPRkVZKGJdRg_U3VPjVrx",
  bucket: "mallang-photos",
  table: "mallang_posts",
  adminPin: ""
};
