/*
 * 말랑학개론 · 부스 예약 사이트 설정
 * ------------------------------------------------------------
 * 아래 값만 바꾸면 사이트 전체에 바로 반영돼요. (5초 수정!)
 *
 * 1) 이벤트 정보 (임시 설정 — 바뀌면 여기만 고치면 돼요)
 *    - dateLabel    : 화면에 보여 줄 날짜 문구
 *    - eventDate    : 휴대폰 캘린더(.ics) 저장용 실제 날짜 (YYYY-MM-DD)
 *    - locationLabel: 부스 장소 (정해지면 "본관 1층 시청각실"처럼 바꾸기)
 *    - slots        : 운영 타임 목록 (여기 적은 순서대로 표시)
 *    - capacity     : 타임당 기본 정원 (12자리)
 *    - slotCapacities: 타임별로 정원이 다를 때만 적기 (없으면 capacity 사용)
 *    - slotMinutes  : 한 타임 길이(분) — 캘린더 종료 시각 계산용
 *
 * 2) 운영진 PIN
 *    - adminPin     : 하단 "운영진" 버튼으로 들어갈 때 묻는 숫자 PIN
 *    - 비워 두면 PIN 없이 바로 열려요.
 *    (config.js는 누구나 볼 수 있는 파일이라 화면 잠금용이에요!)
 *
 * 3) Supabase 연결 (선택)
 *    - supabaseUrl / supabaseAnonKey 가 비어 있으면 "미리보기(로컬) 모드"로 동작해요.
 *      → 이 기기의 localStorage 에만 저장돼서 혼자서 예약·취소·문자 버튼까지 다 체험 가능.
 *    - 두 값을 채우면 "실시간 공유 모드"로 자동 전환돼요 (모두가 같은 예약 현황을 봐요).
 *      a. https://supabase.com 에서 프로젝트를 만듭니다.
 *      b. SQL Editor 에 supabase_book_setup.sql 내용을 통째로 붙여넣고 Run!
 *      c. Project Settings → API 에서 Project URL 과 anon public key 를 복사해 붙여넣기.
 *    - service_role / secret key 는 절대 넣지 마세요!
 */
window.MALLANG_BOOK_CONFIG = {
  // --- Supabase (비워 두면 미리보기 모드) ---
  supabaseUrl: "https://kpwfslawtleiugcsndyo.supabase.co",
  supabaseAnonKey: "sb_publishable_ghZz7mq0B_GPRkVZKGJdRg_U3VPjVrx",
  table: "mallang_reservations",

  // --- 운영진 PIN ---
  adminPin: "1021",

  // --- 이벤트 정보 (임시 설정) ---
  dateLabel: "2026년 12월 24일 (목) · 송학제",
  eventDate: "2026-12-24",
  locationLabel: "공용6실",
  slotMinutes: 20,
  capacity: 12,
  slotCapacities: {
    "08:20": 13,
    "11:00": 14
  },
  slots: [
    "08:20",
    "08:40",
    "09:00",
    "09:20",
    "09:40",
    "10:00",
    "10:20",
    "10:40",
    "11:00"
  ]
};
