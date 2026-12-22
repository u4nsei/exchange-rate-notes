/* ============================================================
   말랑학개론 · 부스 예약 앱
   - config.js 값으로 미리보기(로컬 localStorage) / Supabase 실시간 모드 자동 전환
   ============================================================ */
(function () {
  'use strict';

  /* ---------- 설정 ---------- */
  var CFG = window.MALLANG_BOOK_CONFIG || {};
  var SLOTS = Array.isArray(CFG.slots) ? CFG.slots.slice() : [];
  var CAPACITY = Number(CFG.capacity) > 0 ? Math.floor(Number(CFG.capacity)) : 12;
  var SLOT_CAPACITIES = (CFG.slotCapacities && typeof CFG.slotCapacities === 'object') ? CFG.slotCapacities : {};
  var MAX_PARTY = 12; // 한 예약당 최대 인원 (DB 제약 party_size <= 12, 남은 자리와 무관하게 12명 상한)
  var TABLE = String(CFG.table || 'mallang_reservations');
  var ADMIN_PIN = String(CFG.adminPin == null ? '' : CFG.adminPin).trim();
  var EVENT_DATE = String(CFG.eventDate || '').trim();
  var SLOT_MINUTES = Number(CFG.slotMinutes) > 0 ? Math.floor(Number(CFG.slotMinutes)) : 30;
  var LOCATION = String(CFG.locationLabel || '공용6실');
  var DATE_LABEL = String(CFG.dateLabel || '');
  var SUPABASE_URL = String(CFG.supabaseUrl || '').trim().replace(/\/+$/, '');
  var SUPABASE_KEY = String(CFG.supabaseAnonKey || '').trim();
  var LIVE = Boolean(SUPABASE_URL && SUPABASE_KEY);

  var LS_RES = 'mallang_book_reservations_v1';
  var LS_NOW = 'mallang_book_now_slot_v1';
  var SS_ADMIN = 'mallang_book_admin_v1';
  var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  /* ---------- DOM ---------- */
  var $ = function (sel) { return document.querySelector(sel); };

  var el = {
    previewBar: $('#previewBar'),
    eventDate: $('#eventDateText'),
    eventTime: $('#eventTimeText'),
    eventLocation: $('#eventLocationText'),
    nowBanner: $('#nowBanner'),
    nowBannerText: $('#nowBannerText'),
    leftSummary: $('#leftSummary'),
    gridError: $('#gridError'),
    slotGrid: $('#slotGrid'),
    openMyBtn: $('#openMyBtn'),
    openAdminBtn: $('#openAdminBtn'),

    sheetBackdrop: $('#sheetBackdrop'),
    sheet: $('#sheet'),
    viewForm: $('#viewForm'),
    viewDone: $('#viewDone'),
    viewMy: $('#viewMy'),

    formSlotTime: $('#formSlotTime'),
    formSlotLeft: $('#formSlotLeft'),
    reserveForm: $('#reserveForm'),
    inputStudent: $('#inputStudent'),
    inputPhone: $('#inputPhone'),
    inputParty: $('#inputParty'),
    partyMinusBtn: $('#partyMinusBtn'),
    partyPlusBtn: $('#partyPlusBtn'),
    partyValue: $('#partyValue'),
    partyHint: $('#partyHint'),
    formError: $('#formError'),
    submitReserveBtn: $('#submitReserveBtn'),

    doneTime: $('#doneTime'),
    doneParty: $('#doneParty'),
    doneMsg: $('#doneMsg'),
    donePartyText: $('#donePartyText'),
    doneCode: $('#doneCode'),
    doneStudent: $('#doneStudent'),
    doneLocation: $('#doneLocation'),
    doneIcsBtn: $('#doneIcsBtn'),
    doneCloseBtn: $('#doneCloseBtn'),

    myForm: $('#myForm'),
    inputMyQuery: $('#inputMyQuery'),
    myError: $('#myError'),
    myResults: $('#myResults'),
    myEmpty: $('#myEmpty'),

    pinBackdrop: $('#pinBackdrop'),
    pinModal: $('#pinModal'),
    pinForm: $('#pinForm'),
    inputPin: $('#inputPin'),
    pinError: $('#pinError'),
    pinCloseBtn: $('#pinCloseBtn'),

    adminPanel: $('#adminPanel'),
    adminRefreshBtn: $('#adminRefreshBtn'),
    adminCloseBtn: $('#adminCloseBtn'),
    adminSummary: $('#adminSummary'),
    adminModeNote: $('#adminModeNote'),
    adminList: $('#adminList'),
    nowSlotSelect: $('#nowSlotSelect'),

    toast: $('#toast')
  };

  /* ---------- 상태 ---------- */
  var reservations = [];      // [{id, code, slot, student, phone, party_size, created_at}]
  var currentSlot = null;     // 예약 폼에 열린 타임
  var partySize = 1;          // 예약 폼에서 선택한 인원 (1 ~ Math.min(남은 자리, 12))
  var activeSheetView = null; // 'viewForm' | 'viewDone' | 'viewMy' | null
  var lastReservation = null; // 방금 만든 예약 (완료 화면 .ics 용)
  var mySearched = false;
  var adminUnlocked = false;
  var nowSlot = '';
  var refreshFailed = false;

  /* ---------- 유틸 ---------- */
  function pad2(n) { return String(n).padStart(2, '0'); }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function onlyDigits(v) { return String(v == null ? '' : v).replace(/[^0-9]/g, ''); }
  function collapseSpaces(v) { return String(v == null ? '' : v).trim().replace(/\s+/g, ' '); }
  function normKey(v) { return String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase(); }

  function formatPhone(digits) {
    var d = onlyDigits(digits);
    if (!d) return '';
    if (d.startsWith('02')) {
      if (d.length <= 2) return d;
      if (d.length <= 6) return d.slice(0, 2) + '-' + d.slice(2);
      if (d.length <= 9) return d.slice(0, 2) + '-' + d.slice(2, 6) + '-' + d.slice(6, 9);
      return d.slice(0, 2) + '-' + d.slice(2, 6) + '-' + d.slice(6, 10);
    }
    if (d.length <= 3) return d;
    if (d.length <= 7) return d.slice(0, 3) + '-' + d.slice(3);
    if (d.length <= 10) return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6, 10);
    return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7, 11);
  }

  function formatDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function addMinutes(hhmm, mins) {
    var parts = String(hhmm).split(':');
    var h = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (isNaN(h) || isNaN(m)) return hhmm;
    var total = (h * 60 + m + mins) % (24 * 60);
    if (total < 0) total += 24 * 60;
    return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
  }

  function makeId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    } catch (e) { /* ignore */ }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function makeCode(taken) {
    var used = {};
    (taken || []).forEach(function (c) { used[String(c).toUpperCase()] = true; });
    for (var attempt = 0; attempt < 20; attempt++) {
      var code = 'ML-';
      var buf = new Uint32Array(6);
      var ok = false;
      try {
        if (window.crypto && window.crypto.getRandomValues) {
          window.crypto.getRandomValues(buf);
          ok = true;
        }
      } catch (e) { /* ignore */ }
      for (var i = 0; i < 6; i++) {
        var n = ok ? buf[i] : Math.floor(Math.random() * 0xffffffff);
        code += CODE_CHARS[n % CODE_CHARS.length];
      }
      if (!used[code]) return code;
    }
    return 'ML-' + Date.now().toString(36).toUpperCase().slice(-6);
  }

  function lsGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function lsSet(key, value) {
    try { window.localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }
  function ssGet(key) {
    try { return window.sessionStorage.getItem(key); } catch (e) { return null; }
  }
  function ssSet(key, value) {
    try { window.sessionStorage.setItem(key, value); } catch (e) { /* ignore */ }
  }

  /* ---------- 토스트 ---------- */
  var toastTimer = null;
  function toast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 2500);
  }

  /* ---------- 모드 / 기본 문구 ---------- */
  function setupStaticTexts() {
    el.eventDate.textContent = DATE_LABEL || '날짜 추후 공지';
    el.eventLocation.textContent = LOCATION;

    var timeText = '시간 추후 공지';
    if (SLOTS.length) {
      var first = SLOTS[0];
      var lastEnd = addMinutes(SLOTS[SLOTS.length - 1], SLOT_MINUTES);
      timeText = first + ' – ' + lastEnd + ' · ' + SLOT_MINUTES + '분 간격 · 총 ' + totalCapacity() + '자리';
    }
    el.eventTime.textContent = timeText;

    if (LIVE) {
      el.previewBar.hidden = true;
    } else {
      el.previewBar.hidden = false;
      el.previewBar.textContent = '미리보기 모드 · 이 기기에만 저장돼요 · 저장소 연결 후 모두와 공유돼요';
    }

    el.adminModeNote.textContent = LIVE
      ? '실시간 공유 모드 · Supabase(' + TABLE + ')와 동기화 중이에요.'
      : '미리보기 모드예요 · 이 기기의 localStorage에만 저장돼요 (문자 버튼은 실제 문자 앱으로 연결돼요).';
  }

  /* ---------- 데이터 ---------- */
  function normalizePartySize(value) {
    var n = parseInt(value, 10);
    if (!isFinite(n) || n < 1) return 1;
    return Math.min(MAX_PARTY, Math.floor(n));
  }

  function normalizeRow(row) {
    if (!row || typeof row !== 'object') return null;
    var slot = String(row.slot == null ? '' : row.slot);
    var student = String(row.student == null ? '' : row.student);
    var phone = onlyDigits(row.phone);
    if (!slot || !student) return null;
    return {
      id: String(row.id == null ? '' : row.id),
      code: String(row.code == null ? '' : row.code),
      slot: slot,
      student: student,
      phone: phone,
      party_size: normalizePartySize(row.party_size),
      created_at: row.created_at ? String(row.created_at) : new Date().toISOString()
    };
  }

  function api(path, options) {
    var opts = options || {};
    var headers = {
      'apikey': SUPABASE_KEY,
      'Authorization': 'Bearer ' + SUPABASE_KEY,
      'Content-Type': 'application/json'
    };
    if (opts.headers) {
      Object.keys(opts.headers).forEach(function (k) { headers[k] = opts.headers[k]; });
    }
    return fetch(SUPABASE_URL + '/rest/v1/' + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        if (text) {
          try { data = JSON.parse(text); } catch (e) { data = text; }
        }
        if (!res.ok) {
          var msg = (data && (data.message || data.error_description || data.hint || data.error)) || ('HTTP ' + res.status);
          var err = new Error(String(msg));
          err.status = res.status;
          err.body = data;
          throw err;
        }
        return data;
      });
    });
  }

  function localRows() {
    var raw = lsGet(LS_RES);
    if (!raw) return [];
    try {
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function fetchAll() {
    if (!LIVE) return Promise.resolve(localRows());
    return api(TABLE + '?select=id,code,slot,student,phone,party_size,created_at&order=created_at.asc')
      .then(function (rows) { return Array.isArray(rows) ? rows : []; });
  }

  function refresh(opts) {
    var o = opts || {};
    return fetchAll().then(function (rows) {
      reservations = rows.map(normalizeRow).filter(Boolean);
      refreshFailed = false;
      el.gridError.hidden = true;
      renderSlots();
      if (!o.silent) {
        if (!el.adminPanel.hidden) renderAdmin();
        if (activeSheetView === 'viewForm' && currentSlot) updateFormSlotInfo();
        if (activeSheetView === 'viewMy' && mySearched) runMyLookup(true);
      } else if (activeSheetView === 'viewForm' && currentSlot) {
        updateFormSlotInfo();
      }
      return reservations;
    }).catch(function (err) {
      console.error('[mallang-book] refresh failed', err);
      refreshFailed = true;
      el.gridError.textContent = '예약 현황을 불러오지 못했어요. 잠시 후 새로고침해 주세요.';
      el.gridError.hidden = false;
      if (!o.silent) toast('예약 현황을 불러오지 못했어요.');
      renderSlots();
    });
  }

  function seatCount(r) {
    return normalizePartySize(r && r.party_size);
  }

  // 타임별 "사용 자리 수" = 예약 건수가 아니라 sum(party_size)
  function seatsBySlot() {
    var map = Object.create(null);
    reservations.forEach(function (r) {
      map[r.slot] = (map[r.slot] || 0) + seatCount(r);
    });
    return map;
  }

  // 타임별 정원: config.slotCapacities 에 값이 있으면 그 정원, 없으면 기본 capacity
  function capacityFor(slot) {
    var n = Number(SLOT_CAPACITIES[slot]);
    return (isFinite(n) && Math.floor(n) > 0) ? Math.floor(n) : CAPACITY;
  }

  function totalCapacity() {
    var sum = 0;
    SLOTS.forEach(function (s) { sum += capacityFor(s); });
    return sum;
  }

  function remainingFor(slot) {
    return Math.max(0, capacityFor(slot) - (seatsBySlot()[slot] || 0));
  }

  function slotIndex(slot) { return SLOTS.indexOf(slot); }

  /* ---------- 시간표 렌더 ---------- */
  function renderSlots() {
    var counts = seatsBySlot();
    var totalCap = totalCapacity();
    var totalUsed = 0;

    var html = SLOTS.map(function (slot) {
      var cap = capacityFor(slot);
      var used = Math.min(cap, counts[slot] || 0);
      totalUsed += used;
      var left = Math.max(0, cap - used);
      var full = left <= 0;

      var dots = '';
      for (var i = 0; i < cap; i++) {
        dots += '<span class="dot' + (i < used ? ' is-used' : '') + '"></span>';
      }

      var badge = '';
      if (full) badge = '<span class="slot-badge is-closed">마감</span>';
      else if (left <= 3) badge = '<span class="slot-badge">마감 임박</span>';

      var aria = slot + ' 타임 · ' + (full ? '마감' : '남은 자리 ' + left + '자리');

      return '<button type="button" class="slot-card' + (full ? ' is-full' : '') + (slot === nowSlot ? ' is-now' : '') + '"' +
        ' data-slot="' + esc(slot) + '"' + (full ? ' disabled aria-disabled="true"' : '') +
        ' aria-label="' + esc(aria) + '">' +
        '<span class="slot-top">' +
          '<span class="slot-time">' + esc(slot) + '</span>' +
          badge +
        '</span>' +
        '<span class="slot-meta">남은 자리 <b>' + left + '</b> / ' + cap + '</span>' +
        '<span class="slot-dots" aria-hidden="true">' + dots + '</span>' +
      '</button>';
    }).join('');

    el.slotGrid.innerHTML = html || '<p class="my-empty">운영 시간이 아직 설정되지 않았어요.</p>';
    el.leftSummary.innerHTML = '남은 자리 <b>' + Math.max(0, totalCap - totalUsed) + '</b> / ' + totalCap;

    if (SLOTS.length && currentSlot && activeSheetView === 'viewForm') updateFormSlotInfo();
  }

  function renderNowBanner() {
    var valid = nowSlot && SLOTS.indexOf(nowSlot) !== -1;
    if (valid) {
      el.nowBanner.hidden = false;
      el.nowBannerText.innerHTML = '지금 입장 중 · <b>' + esc(nowSlot) + '</b> 타임';
    } else {
      el.nowBanner.hidden = true;
      el.nowBannerText.textContent = '';
    }
  }

  /* ---------- 바텀시트 ---------- */
  var sheetViews = ['viewForm', 'viewDone', 'viewMy'];

  function showSheetView(viewId) {
    activeSheetView = viewId;
    sheetViews.forEach(function (id) {
      var node = document.getElementById(id);
      if (node) node.hidden = (id !== viewId);
    });
  }

  function openSheet(viewId) {
    el.sheetBackdrop.hidden = false;
    el.sheet.hidden = false;
    el.sheet.scrollTop = 0;
    showSheetView(viewId);
    document.body.classList.add('no-scroll');
  }

  function closeSheet() {
    el.sheet.hidden = true;
    el.sheetBackdrop.hidden = true;
    activeSheetView = null;
    currentSlot = null;
    document.body.classList.remove('no-scroll');
  }

  function clearFormError() {
    el.formError.hidden = true;
    el.formError.textContent = '';
  }

  function showFormError(message) {
    el.formError.textContent = message;
    el.formError.hidden = false;
  }

  function updatePartyUI() {
    var left = currentSlot ? remainingFor(currentSlot) : 0;
    var maxParty = Math.min(left, MAX_PARTY);
    if (left < 1) maxParty = 1;

    if (partySize > maxParty) partySize = maxParty;
    if (partySize < 1) partySize = 1;

    el.partyValue.textContent = partySize + '명';
    if (el.inputParty) el.inputParty.value = String(partySize);
    el.partyMinusBtn.disabled = left < 1 || partySize <= 1;
    el.partyPlusBtn.disabled = left < 1 || partySize >= maxParty;
    el.partyHint.textContent = left > 0
      ? ('남은 자리 ' + maxParty + '명까지 예약할 수 있어요')
      : '남은 자리가 없어 예약할 수 없어요';
  }

  function updateFormSlotInfo() {
    if (!currentSlot) return;
    var left = remainingFor(currentSlot);
    el.formSlotTime.textContent = currentSlot;
    el.formSlotLeft.textContent = left > 0 ? ('남은 자리 ' + left + ' / ' + capacityFor(currentSlot)) : '마감된 타임이에요';
    updatePartyUI();
    if (left <= 0 && activeSheetView === 'viewForm') {
      el.submitReserveBtn.disabled = true;
      showFormError('이 타임은 방금 마감됐어요. 다른 타임을 선택해 주세요.');
    } else if (left > 0) {
      el.submitReserveBtn.disabled = false;
      if (el.formError.textContent.indexOf('방금 마감') !== -1) clearFormError();
    }
  }

  function openReserveSheet(slot) {
    if (SLOTS.indexOf(slot) === -1) return;
    if (remainingFor(slot) <= 0) {
      toast('이 타임은 마감됐어요. 다른 타임을 선택해 주세요.');
      refresh({ silent: true });
      return;
    }
    currentSlot = slot;
    partySize = 1;
    el.reserveForm.reset();
    el.inputPhone.value = '';
    clearFormError();
    el.submitReserveBtn.disabled = false;
    updateFormSlotInfo();
    openSheet('viewForm');
    setTimeout(function () {
      try { el.inputStudent.focus({ preventScroll: true }); } catch (e) { el.inputStudent.focus(); }
    }, 300);
  }

  /* ---------- 예약 폼 ---------- */
  function validateReservation(student, digits) {
    if (!student || student.replace(/\s/g, '').length < 2) {
      return '학번·이름을 입력해 주세요. (예: 20101 오시온)';
    }
    if (student.length > 30) return '학번·이름이 너무 길어요.';
    if (!/^01[016789][0-9]{7,8}$/.test(digits)) {
      return '휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)';
    }
    return '';
  }

  function setSubmitLoading(loading) {
    el.submitReserveBtn.disabled = loading;
    el.submitReserveBtn.textContent = loading ? '예약하는 중...' : '예약하기';
  }

  function handleReserveSubmit(event) {
    event.preventDefault();
    if (!currentSlot) return;

    var student = collapseSpaces(el.inputStudent.value);
    var digits = onlyDigits(el.inputPhone.value);
    var error = validateReservation(student, digits);
    if (error) {
      showFormError(error);
      return;
    }

    var party = normalizePartySize(partySize);

    // 최신 현황으로 한 번 더 확인 (사용 자리 수 = sum(party_size))
    var cap = capacityFor(currentSlot);
    var used = seatsBySlot()[currentSlot] || 0;
    if (used >= cap) {
      showFormError('아쉽게도 이 타임은 방금 마감됐어요. 다른 타임을 선택해 주세요.');
      updateFormSlotInfo();
      refresh({ silent: true });
      return;
    }
    if (used + party > cap) {
      var leftNow = Math.max(0, cap - used);
      partySize = Math.max(1, Math.min(partySize, leftNow));
      updatePartyUI();
      showFormError('남은 자리 ' + leftNow + '명까지만 예약할 수 있어요. 인원을 다시 선택해 주세요.');
      refresh({ silent: true });
      return;
    }
    var duplicate = reservations.some(function (r) {
      return r.slot === currentSlot && normKey(r.student) === normKey(student);
    });
    if (duplicate) {
      showFormError('이미 같은 타임에 예약이 있어요. 상단 \'내 예약\'에서 확인해 주세요.');
      return;
    }

    clearFormError();
    setSubmitLoading(true);

    var slot = currentSlot;

    var createPromise;
    if (LIVE) {
      createPromise = api('rpc/mallang_reserve', {
        method: 'POST',
        body: JSON.stringify({
          p_slot: slot,
          p_student: student,
          p_phone: digits,
          p_capacity: capacityFor(slot),
          p_party_size: party
        })
      }).then(function (out) {
        var created = Array.isArray(out) ? out[0] : out;
        if (!created || !created.id) throw new Error('EMPTY_RESULT');
        return normalizeRow(created);
      });
    } else {
      createPromise = new Promise(function (resolve, reject) {
        var rows = localRows();
        var localUsed = rows.filter(function (r) { return String(r.slot) === slot; })
          .reduce(function (sum, r) { return sum + normalizePartySize(r.party_size); }, 0);
        if (localUsed + party > capacityFor(slot)) { reject(new Error('SLOT_FULL')); return; }
        var localDup = rows.some(function (r) {
          return String(r.slot) === slot && normKey(r.student) === normKey(student);
        });
        if (localDup) { reject(new Error('DUPLICATE')); return; }

        var created = {
          id: makeId(),
          code: makeCode(rows.map(function (r) { return r.code; })),
          slot: slot,
          student: student,
          phone: digits,
          party_size: party,
          created_at: new Date().toISOString()
        };
        rows.push(created);
        if (!lsSet(LS_RES, JSON.stringify(rows))) {
          reject(new Error('STORAGE_FAILED'));
          return;
        }
        resolve(created);
      });
    }

    createPromise.then(function (created) {
      lastReservation = created;
      return refresh({ silent: true }).then(function () {
        showDone(created);
      });
    }).catch(function (err) {
      console.error('[mallang-book] reserve failed', err);
      var msg = String((err && err.message) || '');
      if (/SLOT_FULL/.test(msg)) {
        showFormError('아쉽게도 이 타임은 방금 마감됐어요. 다른 타임을 선택해 주세요.');
        refresh({ silent: true }).then(updateFormSlotInfo);
      } else if (/DUPLICATE/.test(msg)) {
        showFormError('이미 같은 타임에 예약이 있어요. 상단 \'내 예약\'에서 확인해 주세요.');
      } else if (/INVALID/.test(msg)) {
        showFormError('입력 내용을 확인해 주세요.');
      } else if (/STORAGE_FAILED/.test(msg)) {
        showFormError('이 기기에 저장하지 못했어요. 브라우저 저장 공간을 확인해 주세요.');
      } else {
        showFormError('예약에 실패했어요. 잠시 후 다시 시도해 주세요.');
      }
    }).then(function () {
      setSubmitLoading(false);
    });
  }

  function showDone(r) {
    var n = normalizePartySize(r.party_size);
    el.doneTime.textContent = r.slot;
    el.doneParty.textContent = n + '명';
    el.donePartyText.textContent = n + '명';
    el.doneMsg.textContent = n >= 2 ? (n + '명 예약이 확정됐어요.') : '예약이 확정됐어요.';
    el.doneCode.textContent = r.code || '-';
    el.doneStudent.textContent = r.student;
    el.doneLocation.textContent = LOCATION;
    openSheet('viewDone');
    el.sheet.scrollTop = 0;
    setTimeout(function () {
      try { el.doneIcsBtn.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }, 320);
  }

  /* ---------- 휴대폰 캘린더(.ics) ---------- */
  function buildIcs(r) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(EVENT_DATE) || !r || !r.slot) return null;
    var dateParts = EVENT_DATE.split('-').map(Number);
    var timeParts = String(r.slot).split(':').map(Number);
    if (dateParts.length !== 3 || timeParts.length !== 2) return null;
    if (dateParts.some(isNaN) || timeParts.some(isNaN)) return null;

    var start = new Date(dateParts[0], dateParts[1] - 1, dateParts[2], timeParts[0], timeParts[1], 0);
    var end = new Date(start.getTime() + SLOT_MINUTES * 60000);

    var localStamp = function (d) {
      return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
        'T' + pad2(d.getHours()) + pad2(d.getMinutes()) + '00';
    };
    var utcStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    var escIcs = function (s) {
      return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
    };

    var summary = '말랑학개론 부스 체험 (' + r.slot + ')';
    var partyN = normalizePartySize(r.party_size);
    var description = '예약 번호 ' + (r.code || '-') + (partyN >= 2 ? ' · ' + partyN + '명' : '') + ' · 5분 전까지 와 주세요. ※ 시간·장소는 변경될 수 있어요.';

    var lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//EDV//Mallang Book//KO',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VTIMEZONE',
      'TZID:Asia/Seoul',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0900',
      'TZOFFSETTO:+0900',
      'TZNAME:KST',
      'END:STANDARD',
      'END:VTIMEZONE',
      'BEGIN:VEVENT',
      'UID:mallang-book-' + escIcs(r.code || r.id || 'reservation') + '@edv',
      'DTSTAMP:' + utcStamp,
      'DTSTART;TZID=Asia/Seoul:' + localStamp(start),
      'DTEND;TZID=Asia/Seoul:' + localStamp(end),
      'SUMMARY:' + escIcs(summary),
      'LOCATION:' + escIcs(LOCATION),
      'DESCRIPTION:' + escIcs(description),
      'STATUS:CONFIRMED',
      'BEGIN:VALARM',
      'TRIGGER:-PT10M',
      'ACTION:DISPLAY',
      'DESCRIPTION:' + escIcs('말랑학개론 부스 체험 10분 전이에요'),
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ];
    return lines.join('\r\n') + '\r\n';
  }

  function downloadIcs(r) {
    var ics = buildIcs(r);
    if (!ics) {
      toast('캘린더에 저장할 날짜가 설정되지 않았어요.');
      return;
    }
    var blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'mallang-book-' + String(r.slot).replace(':', '') + '-' + (r.code || 'reservation') + '.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    toast('캘린더 파일(.ics)을 준비했어요. 열어서 추가해 주세요.');
  }

  /* ---------- 내 예약 확인 ---------- */
  function clearMyError() {
    el.myError.hidden = true;
    el.myError.textContent = '';
  }
  function showMyError(message) {
    el.myError.textContent = message;
    el.myError.hidden = false;
  }

  function openMySheet() {
    clearMyError();
    el.myResults.innerHTML = '';
    el.myEmpty.hidden = true;
    mySearched = false;

    if (lastReservation && !el.inputMyQuery.value.trim()) {
      el.inputMyQuery.value = lastReservation.student;
    }

    openSheet('viewMy');
    if (el.inputMyQuery.value.trim()) {
      runMyLookup(false);
    } else {
      setTimeout(function () {
        try { el.inputMyQuery.focus({ preventScroll: true }); } catch (e) { el.inputMyQuery.focus(); }
      }, 300);
    }
  }

  function findMyHits(query) {
    var raw = String(query || '').trim();
    var qDigits = onlyDigits(raw);
    var digitsOnlyInput = /^[0-9\-\s]+$/.test(raw);
    var qKey = normKey(raw);

    return reservations.filter(function (r) {
      if (digitsOnlyInput) return qDigits.length > 0 && onlyDigits(r.phone) === qDigits;
      return normKey(r.student) === qKey;
    }).sort(function (a, b) {
      var ia = slotIndex(a.slot);
      var ib = slotIndex(b.slot);
      if (ia === -1) ia = 999;
      if (ib === -1) ib = 999;
      if (ia !== ib) return ia - ib;
      return String(a.created_at).localeCompare(String(b.created_at));
    });
  }

  function runMyLookup(fromRefresh) {
    var raw = el.inputMyQuery.value.trim();
    clearMyError();
    mySearched = true;

    if (!raw) {
      if (!fromRefresh) showMyError('학번·이름 또는 전화번호를 입력해 주세요.');
      el.myResults.innerHTML = '';
      el.myEmpty.hidden = true;
      return;
    }

    var hits = findMyHits(raw);
    if (!hits.length) {
      el.myResults.innerHTML = '';
      el.myEmpty.hidden = false;
      return;
    }

    el.myEmpty.hidden = true;
    el.myResults.innerHTML = hits.map(function (r) {
      var n = normalizePartySize(r.party_size);
      return '<article class="res-card" data-id="' + esc(r.id) + '">' +
        '<div class="res-top">' +
          '<div class="res-top-left">' +
            '<span class="res-time">' + esc(r.slot) + '</span>' +
            '<span class="party-badge res-party">' + n + '명</span>' +
          '</div>' +
          '<span class="res-code">' + esc(r.code || '') + '</span>' +
        '</div>' +
        '<p class="res-line"><b>' + esc(r.student) + '</b></p>' +
        '<p class="res-line">' + esc(formatPhone(r.phone)) + '</p>' +
        '<p class="res-line res-small">예약 ' + esc(formatDateTime(r.created_at)) + ' · 부스 ' + esc(LOCATION) + '</p>' +
        '<div class="res-actions">' +
          '<button type="button" class="btn-soft" data-ics="' + esc(r.id) + '">캘린더 추가</button>' +
          '<button type="button" class="btn-soft is-cancel" data-cancel="' + esc(r.id) + '">예약 취소</button>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  function findByAttr(attr, value) {
    for (var i = 0; i < reservations.length; i++) {
      if (reservations[i][attr] === value) return reservations[i];
    }
    return null;
  }

  function cancelReservation(r) {
    if (!r) return Promise.resolve(false);

    var promise;
    if (LIVE) {
      promise = api('rpc/mallang_cancel', {
        method: 'POST',
        body: JSON.stringify({ p_id: r.id, p_match: r.phone })
      }).then(function (ok) { return ok === true; });
    } else {
      promise = new Promise(function (resolve) {
        var rows = localRows();
        var before = rows.length;
        rows = rows.filter(function (row) { return String(row.id) !== String(r.id); });
        if (rows.length === before) { resolve(false); return; }
        lsSet(LS_RES, JSON.stringify(rows));
        resolve(true);
      });
    }

    return promise.then(function (ok) {
      if (!ok) {
        toast('예약을 취소하지 못했어요. 이미 취소됐거나 정보가 달라요.');
        return refresh({ silent: true });
      }
      if (lastReservation && String(lastReservation.id) === String(r.id)) lastReservation = null;
      toast('예약이 취소됐어요.');
      return refresh({ silent: true }).then(function () {
        if (activeSheetView === 'viewMy' && mySearched) runMyLookup(true);
      });
    }).catch(function (err) {
      console.error('[mallang-book] cancel failed', err);
      toast('예약 취소에 실패했어요. 잠시 후 다시 시도해 주세요.');
    });
  }

  /* ---------- 운영진 PIN ---------- */
  function openPin() {
    el.pinForm.reset();
    el.pinError.hidden = true;
    el.pinError.textContent = '';
    el.pinBackdrop.hidden = false;
    el.pinModal.hidden = false;
    document.body.classList.add('no-scroll');
    setTimeout(function () {
      try { el.inputPin.focus({ preventScroll: true }); } catch (e) { el.inputPin.focus(); }
    }, 200);
  }

  function closePin() {
    el.pinModal.hidden = true;
    el.pinBackdrop.hidden = true;
    if (el.sheet.hidden && el.adminPanel.hidden) document.body.classList.remove('no-scroll');
  }

  function handlePinSubmit(event) {
    event.preventDefault();
    var value = String(el.inputPin.value || '').trim();
    if (value && value === ADMIN_PIN) {
      adminUnlocked = true;
      ssSet(SS_ADMIN, '1');
      closePin();
      openAdmin();
      return;
    }
    el.pinError.textContent = 'PIN이 맞지 않아요. 다시 입력해 주세요.';
    el.pinError.hidden = false;
    el.inputPin.value = '';
    try { el.inputPin.focus(); } catch (e) { /* ignore */ }
  }

  function requestAdmin() {
    if (adminUnlocked || ssGet(SS_ADMIN) === '1' || !ADMIN_PIN) {
      adminUnlocked = true;
      openAdmin();
    } else {
      openPin();
    }
  }

  /* ---------- 운영진 화면 ---------- */
  function openAdmin() {
    el.adminPanel.hidden = false;
    document.body.classList.add('no-scroll');
    el.adminPanel.scrollTop = 0;
    renderAdmin();
    refresh({ silent: true }).then(function () {
      if (!el.adminPanel.hidden) renderAdmin();
    });
  }

  function closeAdmin() {
    el.adminPanel.hidden = true;
    if (el.sheet.hidden && el.pinModal.hidden) document.body.classList.remove('no-scroll');
  }

  function smsMessage(slot, party) {
    var n = parseInt(party, 10);
    var partyText = (isFinite(n) && n >= 2) ? ('(' + n + '명)') : '';
    return '[말랑학개론] 곧 예약하신 ' + slot + ' 타임' + partyText + '이에요! 5분 전까지 공용6실 부스로 와 주세요.';
  }

  function smsHref(phones, slot, party) {
    return 'sms:' + phones.join(',') + '?&body=' + encodeURIComponent(smsMessage(slot, party));
  }

  // 전체 문자용 인원: 한 타임 예약들이 모두 같은 인원이면 그 인원,
  // 섞여 있으면(1명+3명 등) 모두에게 맞는 숫자가 없으므로 인원 문구를 생략(1)
  function batchPartyFor(list) {
    if (!list.length) return 1;
    var first = seatCount(list[0]);
    for (var i = 1; i < list.length; i++) {
      if (seatCount(list[i]) !== first) return 1;
    }
    return first;
  }

  function renderAdmin() {
    var seats = seatsBySlot();
    var totalCap = totalCapacity();
    var totalUsed = 0;
    SLOTS.forEach(function (s) {
      totalUsed += Math.min(capacityFor(s), seats[s] || 0);
    });

    el.adminSummary.innerHTML =
      '<div class="stat"><span>총 예약 인원</span><b>' + totalUsed + '</b></div>' +
      '<div class="stat"><span>남은 자리</span><b>' + Math.max(0, totalCap - totalUsed) + '</b></div>' +
      '<div class="stat"><span>예약 건수</span><b>' + reservations.length + '</b></div>';

    var options = '<option value="">선택 안 함</option>';
    SLOTS.forEach(function (s) {
      options += '<option value="' + esc(s) + '"' + (s === nowSlot ? ' selected' : '') + '>' + esc(s) + ' 타임</option>';
    });
    el.nowSlotSelect.innerHTML = options;

    el.adminList.innerHTML = SLOTS.map(function (slot) {
      var list = reservations.filter(function (r) { return r.slot === slot; }).sort(function (a, b) {
        return String(a.created_at).localeCompare(String(b.created_at));
      });
      var used = list.reduce(function (sum, r) { return sum + seatCount(r); }, 0);
      var cap = capacityFor(slot);
      var usedShown = Math.min(cap, used);
      var full = used >= cap;
      var phones = list.map(function (r) { return onlyDigits(r.phone); }).filter(Boolean);

      var head = '<div class="admin-slot-head">' +
        '<div><span class="admin-slot-time">' + esc(slot) + '</span>' +
        '<span class="admin-slot-count">' + usedShown + ' / ' + cap + (full ? ' · 마감' : '') + '</span></div>' +
        (phones.length
          ? '<a class="btn-sms-all" href="' + esc(smsHref(phones, slot, batchPartyFor(list))) + '" data-sms-all="' + esc(slot) + '">전체 문자 보내기</a>'
          : '<span class="btn-sms-all is-disabled">전체 문자 보내기</span>') +
      '</div>';

      if (!list.length) {
        return '<section class="admin-slot">' + head + '<p class="admin-empty">예약 없음</p></section>';
      }

      var cards = list.map(function (r) {
        var n = seatCount(r);
        var msg = smsMessage(slot, n);
        var oneHref = 'sms:' + onlyDigits(r.phone) + '?&body=' + encodeURIComponent(msg);
        var phoneText = formatPhone(r.phone);
        return '<article class="admin-res" data-id="' + esc(r.id) + '">' +
          '<div class="admin-res-top">' +
            '<span class="admin-res-name">' + esc(r.student) + ' <span class="admin-res-party">· ' + n + '명</span></span>' +
            '<span class="admin-res-code">' + esc(r.code || '') + '</span>' +
          '</div>' +
          '<div class="admin-res-sub">' +
            '<span class="phone">' + esc(phoneText) + '</span>' +
            '<span class="dot-sep">·</span>' +
            '<span title="' + esc(r.created_at) + '">예약 ' + esc(formatDateTime(r.created_at)) + '</span>' +
          '</div>' +
          '<div class="admin-res-actions">' +
            '<a class="admin-act is-sms" href="' + esc(oneHref) + '" data-sms-one="' + esc(r.id) + '">문자</a>' +
            '<button type="button" class="admin-act" data-copy="' + esc(phoneText) + '">번호 복사</button>' +
            '<button type="button" class="admin-act is-delete" data-delete="' + esc(r.id) + '">예약 삭제</button>' +
          '</div>' +
        '</article>';
      }).join('');

      return '<section class="admin-slot">' + head + '<div class="admin-res-list">' + cards + '</div></section>';
    }).join('');
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () {
        return legacyCopy(text);
      });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  function deleteReservation(r) {
    if (!r) return Promise.resolve();

    var promise;
    if (LIVE) {
      promise = api('rpc/mallang_admin_delete', {
        method: 'POST',
        body: JSON.stringify({ p_id: r.id })
      }).then(function () { return true; });
    } else {
      promise = new Promise(function (resolve) {
        var rows = localRows();
        var before = rows.length;
        rows = rows.filter(function (row) { return String(row.id) !== String(r.id); });
        if (rows.length === before) { resolve(false); return; }
        lsSet(LS_RES, JSON.stringify(rows));
        resolve(true);
      });
    }

    return promise.then(function (ok) {
      if (ok === false) {
        toast('이미 삭제된 예약이에요.');
        return refresh({ silent: true }).then(function () {
          if (!el.adminPanel.hidden) renderAdmin();
        });
      }
      toast('예약을 삭제했어요.');
      if (lastReservation && String(lastReservation.id) === String(r.id)) lastReservation = null;
      return refresh({ silent: true }).then(function () {
        if (!el.adminPanel.hidden) renderAdmin();
        if (activeSheetView === 'viewMy' && mySearched) runMyLookup(true);
      });
    }).catch(function (err) {
      console.error('[mallang-book] delete failed', err);
      toast('삭제에 실패했어요. 잠시 후 다시 시도해 주세요.');
    });
  }

  function handleAdminListClick(event) {
    var copyBtn = event.target.closest('[data-copy]');
    if (copyBtn) {
      var phone = copyBtn.getAttribute('data-copy');
      copyBtn.disabled = true;
      copyText(phone).then(function (ok) {
        copyBtn.disabled = false;
        toast(ok ? '번호를 복사했어요 (' + phone + ')' : '복사하지 못했어요.');
      });
      return;
    }

    var delBtn = event.target.closest('[data-delete]');
    if (delBtn) {
      var id = delBtn.getAttribute('data-delete');
      if (delBtn.getAttribute('data-armed') !== '1') {
        delBtn.setAttribute('data-armed', '1');
        delBtn.textContent = '한 번 더 누르면 삭제';
        delBtn.classList.add('is-armed');
        setTimeout(function () {
          if (!document.body.contains(delBtn)) return;
          delBtn.setAttribute('data-armed', '');
          delBtn.textContent = '예약 삭제';
          delBtn.classList.remove('is-armed');
        }, 3500);
        return;
      }
      var target = findByAttr('id', id);
      if (target) deleteReservation(target);
    }
  }

  /* ---------- 이벤트 연결 ---------- */
  function bindEvents() {
    // 타임 카드
    el.slotGrid.addEventListener('click', function (event) {
      var card = event.target.closest('.slot-card');
      if (!card || card.disabled) return;
      openReserveSheet(card.getAttribute('data-slot'));
    });

    // 바텀시트 닫기
    el.sheetBackdrop.addEventListener('click', closeSheet);
    el.sheet.addEventListener('click', function (event) {
      if (event.target.closest('[data-close-sheet]')) closeSheet();
    });
    el.doneCloseBtn.addEventListener('click', closeSheet);
    el.doneIcsBtn.addEventListener('click', function () {
      if (lastReservation) downloadIcs(lastReservation);
    });

    // 전화번호 자동 하이픈
    el.inputPhone.addEventListener('input', function () {
      var digits = onlyDigits(el.inputPhone.value).slice(0, 11);
      var formatted = formatPhone(digits);
      if (el.inputPhone.value !== formatted) el.inputPhone.value = formatted;
    });

    // 인원 선택 스테퍼 (- / 1명 / +)
    el.partyMinusBtn.addEventListener('click', function () {
      if (!currentSlot) return;
      if (partySize > 1) partySize--;
      updatePartyUI();
    });
    el.partyPlusBtn.addEventListener('click', function () {
      if (!currentSlot) return;
      var maxParty = Math.min(remainingFor(currentSlot), MAX_PARTY);
      if (partySize < maxParty) partySize++;
      updatePartyUI();
    });

    // 예약 제출
    el.reserveForm.addEventListener('submit', handleReserveSubmit);

    // 내 예약
    el.openMyBtn.addEventListener('click', openMySheet);
    el.myForm.addEventListener('submit', function (event) {
      event.preventDefault();
      runMyLookup(false);
    });
    el.myResults.addEventListener('click', function (event) {
      var icsBtn = event.target.closest('[data-ics]');
      if (icsBtn) {
        var r1 = findByAttr('id', icsBtn.getAttribute('data-ics'));
        if (r1) downloadIcs(r1); else toast('예약 정보를 찾지 못했어요.');
        return;
      }
      var cancelBtn = event.target.closest('[data-cancel]');
      if (cancelBtn) {
        if (cancelBtn.getAttribute('data-armed') !== '1') {
          cancelBtn.setAttribute('data-armed', '1');
          cancelBtn.textContent = '한 번 더 누르면 취소';
          cancelBtn.classList.add('is-armed');
          setTimeout(function () {
            if (!document.body.contains(cancelBtn)) return;
            cancelBtn.setAttribute('data-armed', '');
            cancelBtn.textContent = '예약 취소';
            cancelBtn.classList.remove('is-armed');
          }, 3500);
          return;
        }
        var r2 = findByAttr('id', cancelBtn.getAttribute('data-cancel'));
        if (r2) cancelReservation(r2);
      }
    });

    // 운영진 PIN
    el.openAdminBtn.addEventListener('click', requestAdmin);
    el.pinBackdrop.addEventListener('click', closePin);
    el.pinCloseBtn.addEventListener('click', closePin);
    el.pinForm.addEventListener('submit', handlePinSubmit);

    // 운영진 화면
    el.adminCloseBtn.addEventListener('click', closeAdmin);
    el.adminRefreshBtn.addEventListener('click', function () {
      refresh({ silent: true }).then(function () {
        if (!el.adminPanel.hidden) renderAdmin();
        toast('예약 현황을 새로고침했어요.');
      });
    });
    el.adminList.addEventListener('click', handleAdminListClick);
    el.nowSlotSelect.addEventListener('change', function () {
      nowSlot = el.nowSlotSelect.value || '';
      lsSet(LS_NOW, nowSlot);
      renderNowBanner();
      renderSlots();
      toast(nowSlot ? '상단에 ' + nowSlot + ' 타임 입장 중 배너를 표시할게요.' : '입장 중 배너를 껐어요.');
    });

    // ESC로 닫기
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (!el.pinModal.hidden) { closePin(); return; }
      if (!el.adminPanel.hidden) { closeAdmin(); return; }
      if (!el.sheet.hidden) closeSheet();
    });
  }

  /* ---------- 시작 ---------- */
  function init() {
    nowSlot = lsGet(LS_NOW) || '';
    if (SLOTS.indexOf(nowSlot) === -1) nowSlot = '';

    setupStaticTexts();
    renderNowBanner();
    bindEvents();
    renderSlots();
    refresh({ silent: false });

    // 실시간 모드: 15초마다 남은 자리 갱신 (탭이 보일 때만)
    if (LIVE) {
      setInterval(function () {
        if (document.hidden) return;
        if (!el.adminPanel.hidden) return; // 운영진 화면은 새로고침 버튼으로
        refresh({ silent: true });
      }, 15000);

      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && el.adminPanel.hidden) refresh({ silent: true });
      });
    }

    // 로컬 모드: 다른 탭에서 바뀐 예약도 반영
    window.addEventListener('storage', function (event) {
      if (event.key === LS_RES || event.key === LS_NOW) {
        nowSlot = lsGet(LS_NOW) || '';
        if (SLOTS.indexOf(nowSlot) === -1) nowSlot = '';
        renderNowBanner();
        refresh({ silent: true }).then(function () {
          if (!el.adminPanel.hidden) renderAdmin();
          if (activeSheetView === 'viewMy' && mySearched) runMyLookup(true);
        });
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
