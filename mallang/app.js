/* ============================================================
 * 말랑학개론 · 말랑이 자랑 게시판 — app.js
 * ------------------------------------------------------------
 * · config.js 의 supabaseUrl / supabaseAnonKey 가 비어 있으면
 *   "미리보기(로컬) 모드": 사진을 이 기기 localStorage 에만 저장해요.
 * · 값이 채워져 있으면 "실시간 공유 모드":
 *   Supabase Storage 업로드 + Postgres REST API(조회·좋아요) 를 순수 fetch 로 호출.
 *
 * [관리자 삭제 준비 메모]
 *   - config.js 의 adminPin 을 채우면 푸터에 "관리자" 버튼이 생겨요.
 *   - 비밀번호를 넣으면 카드/라이트박스에 ✕ 삭제 버튼이 나타나고 deletePost() 가 실행돼요.
 *   - Supabase 실시간 모드에서 앱 안 삭제를 쓰려면 supabase_setup.sql 맨 아래의
 *     "임시 admin delete" 정책을 켜야 해요. (평소엔 Supabase 대시보드에서 지우는 게 가장 안전!)
 *   - 미리보기(로컬) 모드에서는 이 기기의 localStorage 에서 바로 지워져요.
 * ============================================================ */
(function () {
  'use strict';

  /* ---------- 설정 ---------- */
  const CFG = window.MALLANG_CONFIG || {};
  const SUPABASE_URL = String(CFG.supabaseUrl || '').trim().replace(/\/+$/, '');
  const SUPABASE_KEY = String(CFG.supabaseAnonKey || '').trim();
  const BUCKET = String(CFG.bucket || 'mallang-photos');
  const TABLE = String(CFG.table || 'mallang_posts');
  const ADMIN_PIN = String(CFG.adminPin || '');
  const IS_REMOTE = Boolean(SUPABASE_URL && SUPABASE_KEY);

  const LOCAL_KEY = 'mallang_gallery_posts_v1';
  const LIKED_KEY = 'mallang_gallery_liked_v1';
  const LOCAL_MAX_POSTS = 8;

  const MAX_SIDE = 1200;      // 긴 변 최대 1200px
  const JPEG_QUALITY = 0.8;   // JPEG 품질 0.8
  const MAX_FILE_MB = 25;     // 원본 파일 안전 상한
  const POLL_MS = 15000;      // 실시간 모드 자동 새로고침 주기

  const DEFAULT_MALLANG_NAME = '말랑이';
  const DEFAULT_AUTHOR = '익명';

  /* ---------- 상태 ---------- */
  const state = {
    posts: [],
    sort: 'new',            // 'new' | 'popular'
    view: 'grid',           // 'grid' | 'feed'
    admin: false,
    uploadOpen: false,
    lightboxId: null,
    pendingBlob: null,
    pendingPreviewUrl: null,
    uploading: false,
    loading: false,
    firstRender: true,
    lastFocusUpload: null,
    lastFocusLightbox: null
  };

  const el = {};
  let likedSet = new Set();
  let toastTimer = null;

  /* ============================================================
   * 유틸
   * ============================================================ */
  function $(id) { return document.getElementById(id); }

  function cacheEls() {
    [
      'previewBar', 'postCount', 'refreshBtn', 'loadingState', 'errorState', 'retryBtn',
      'gallery', 'emptyState', 'noticeStorageNote', 'shareUrl', 'shareBtn', 'adminBtn',
      'uploadBackdrop', 'sheetClose', 'uploadForm', 'photoZone', 'photoEmpty', 'photoPreview',
      'pickAlbumBtn', 'pickCameraBtn', 'fileAlbum', 'fileCamera',
      'inputAuthor', 'inputMallangName', 'inputCaption', 'formError', 'submitBtn', 'submitLabel',
      'lightbox', 'lightboxCount', 'lightboxClose', 'lightboxPrev', 'lightboxNext',
      'lightboxStage', 'lightboxImg', 'lightboxName', 'lightboxCaption', 'lightboxAuthor',
      'lightboxTime', 'lightboxLike', 'lightboxDelete', 'lightboxLikesText', 'toast',
      'statsPosts', 'statsLikes', 'statsPeople'
    ].forEach(function (id) { el[id] = $(id); });
  }

  function userError(message, cause) {
    const err = new Error(message);
    err.userMessage = message;
    if (cause) err.cause = cause;
    return err;
  }

  function safeText(res) {
    try { return res.text(); } catch (e) { return Promise.resolve(''); }
  }

  function restHeaders(extra) {
    return Object.assign({
      'apikey': SUPABASE_KEY,
      'Authorization': 'Bearer ' + SUPABASE_KEY
    }, extra || {});
  }

  function buildPublicUrl(path) {
    const clean = String(path || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
    return SUPABASE_URL + '/storage/v1/object/public/' + BUCKET + '/' + clean;
  }

  function displayName(post) {
    return String(post.mallang_name || '').trim() || DEFAULT_MALLANG_NAME;
  }

  function displayAuthor(post) {
    return String(post.author || '').trim() || DEFAULT_AUTHOR;
  }

  function relativeTime(iso) {
    const t = new Date(iso).getTime();
    if (!t) return '';
    const diff = Date.now() - t;
    if (diff < 60 * 1000) return '방금 전';
    const m = Math.floor(diff / 60000);
    if (m < 60) return m + '분 전';
    const h = Math.floor(m / 60);
    if (h < 24) return h + '시간 전';
    const d = Math.floor(h / 24);
    if (d === 1) return '어제';
    if (d < 7) return d + '일 전';
    const date = new Date(t);
    const now = new Date();
    const md = (date.getMonth() + 1) + '월 ' + date.getDate() + '일';
    return date.getFullYear() === now.getFullYear() ? md : date.getFullYear() + '년 ' + md;
  }

  function fullTime(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function postSig(posts) {
    return posts.map(function (p) {
      return [p.id, p.author, p.mallang_name, p.caption, p.likes, p.created_at, (p.image_url || '').length].join('|');
    }).join('||');
  }

  function sortedPosts() {
    const arr = state.posts.slice();
    if (state.sort === 'popular') {
      arr.sort(function (a, b) {
        const diff = (Number(b.likes) || 0) - (Number(a.likes) || 0);
        if (diff !== 0) return diff;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
    } else {
      arr.sort(function (a, b) {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
    }
    return arr;
  }

  /* ============================================================
   * 좋아요(하트) 저장 — 이 기기에서 한 번 누르면 다시 못 누르게
   * ============================================================ */
  function readLikedSet() {
    try {
      const raw = localStorage.getItem(LIKED_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.map(String) : []);
    } catch (e) {
      return new Set();
    }
  }

  function writeLikedSet() {
    try { localStorage.setItem(LIKED_KEY, JSON.stringify(Array.from(likedSet))); } catch (e) { /* 무시 */ }
  }

  function isLiked(id) { return likedSet.has(String(id)); }

  /* ============================================================
   * 데이터 불러오기 / 저장
   * ============================================================ */
  function loadLocalPosts() {
    let raw = null;
    try { raw = localStorage.getItem(LOCAL_KEY); } catch (e) { raw = null; }
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (p) { return p && p.id && p.image; }).map(function (p) {
        return {
          id: String(p.id),
          image_path: null,
          image_url: p.image,
          author: p.author || '',
          mallang_name: p.mallang_name || '',
          caption: p.caption || '',
          likes: Number(p.likes) || 0,
          created_at: p.created_at || new Date().toISOString()
        };
      });
    } catch (e) {
      return [];
    }
  }

  function toLocalRow(p) {
    return {
      id: p.id,
      image: p.image_url,
      author: p.author,
      mallang_name: p.mallang_name,
      caption: p.caption,
      likes: p.likes,
      created_at: p.created_at
    };
  }

  // localStorage 에 저장. 공간 부족/개수 초과 시 오래된 글을 정리하고, 정리한 개수를 반환.
  function persistLocalPosts() {
    let list = state.posts.slice()
      .sort(function (a, b) { return new Date(b.created_at) - new Date(a.created_at); })
      .map(toLocalRow);
    let trimmed = 0;
    while (list.length > LOCAL_MAX_POSTS) { list.pop(); trimmed++; }
    if (!list.length) {
      // 마지막 사진까지 지운 경우: 빈 목록을 저장해야 새로고침해도 되살아나지 않아요.
      try { localStorage.setItem(LOCAL_KEY, '[]'); } catch (e) { /* 무시 */ }
      return 0;
    }
    while (list.length) {
      try {
        localStorage.setItem(LOCAL_KEY, JSON.stringify(list));
        break;
      } catch (err) {
        if (list.length <= 1) throw userError('이 기기의 저장 공간이 가득 찼어요. 사진을 줄여 다시 시도해 주세요.', err);
        list.pop();
        trimmed++;
      }
    }
    if (trimmed > 0) {
      const keep = new Set(list.map(function (p) { return p.id; }));
      state.posts = state.posts.filter(function (p) { return keep.has(p.id); });
    }
    return trimmed;
  }

  function normalizeRemote(row) {
    return {
      id: String(row.id),
      image_path: row.image_path || null,
      image_url: row.image_path ? buildPublicUrl(row.image_path) : '',
      author: row.author || '',
      mallang_name: row.mallang_name || '',
      caption: row.caption || '',
      likes: Number(row.likes) || 0,
      created_at: row.created_at || new Date().toISOString()
    };
  }

  async function fetchRemotePosts() {
    const q = new URLSearchParams({
      select: 'id,image_path,author,mallang_name,caption,likes,created_at',
      order: 'created_at.desc',
      limit: '200'
    });
    const res = await fetch(SUPABASE_URL + '/rest/v1/' + TABLE + '?' + q.toString(), {
      headers: restHeaders({ 'Accept': 'application/json' })
    });
    if (!res.ok) {
      console.error('[mallang] posts fetch failed', res.status, await safeText(res));
      throw new Error('posts fetch failed: ' + res.status);
    }
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : [])
      .filter(function (r) { return r && r.id && r.image_path; })
      .map(normalizeRemote);
  }

  async function loadPosts(opts) {
    opts = opts || {};
    const silent = Boolean(opts.silent);
    if (state.loading) return;
    state.loading = true;
    el.refreshBtn.classList.add('is-spinning');

    if (!silent) {
      el.errorState.hidden = true;
      if (!state.posts.length) {
        el.emptyState.hidden = true;
        el.gallery.hidden = true;
        el.loadingState.hidden = false;
      }
    }

    try {
      const posts = IS_REMOTE ? await fetchRemotePosts() : loadLocalPosts();
      el.errorState.hidden = true;
      const unchanged = silent && postSig(posts) === postSig(state.posts);
      state.posts = posts;
      if (!unchanged) {
        renderGallery({ animate: state.firstRender });
        if (state.lightboxId) renderLightbox();
      }
      if (opts.manual) toast(IS_REMOTE ? '최신 상태로 불러왔어요!' : '새로고침했어요!');
    } catch (err) {
      console.error('[mallang] 불러오기 실패', err);
      if (!state.posts.length) {
        el.gallery.hidden = true;
        el.emptyState.hidden = true;
        el.errorState.hidden = false;
      } else if (opts.manual) {
        toast('불러오지 못했어요. 잠시 후 다시 시도해 주세요');
      }
    } finally {
      state.loading = false;
      state.firstRender = false;
      el.loadingState.hidden = true;
      el.refreshBtn.classList.remove('is-spinning');
    }
  }

  /* ============================================================
   * 갤러리 그리기
   * ============================================================ */
  function syncTabs() {
    document.querySelectorAll('.tab[data-sort]').forEach(function (tab) {
      const on = tab.dataset.sort === state.sort;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function updateStats() {
    const posts = state.posts;
    const likes = posts.reduce(function (sum, p) { return sum + (Number(p.likes) || 0); }, 0);
    const people = new Set();
    posts.forEach(function (p) {
      const a = String(p.author || '').trim().toLowerCase();
      if (a) people.add(a);
    });
    if (el.statsPosts) el.statsPosts.textContent = String(posts.length);
    if (el.statsLikes) el.statsLikes.textContent = String(likes);
    if (el.statsPeople) el.statsPeople.textContent = String(people.size);
  }

  function syncView() {
    document.querySelectorAll('.view-btn[data-view]').forEach(function (btn) {
      const on = btn.dataset.view === state.view;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (el.gallery) {
      el.gallery.classList.toggle('is-grid', state.view === 'grid');
      el.gallery.classList.toggle('is-feed', state.view === 'feed');
    }
  }

  function renderGallery(opts) {
    opts = opts || {};
    const posts = sortedPosts();
    if (el.postCount) el.postCount.textContent = String(state.posts.length);
    updateStats();
    syncView();
    el.gallery.textContent = '';

    const hasPosts = posts.length > 0;
    el.gallery.hidden = !hasPosts;
    el.emptyState.hidden = hasPosts || !el.errorState.hidden;

    const frag = document.createDocumentFragment();
    posts.forEach(function (post) {
      const card = buildCard(post);
      if (opts.animate) card.classList.add('card-in');
      frag.appendChild(card);
    });
    el.gallery.appendChild(frag);
  }

  function buildDeleteBtn(post) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'card-del';
    del.dataset.delId = post.id;
    del.setAttribute('aria-label', displayName(post) + ' 삭제');
    del.textContent = '✕';
    return del;
  }

  function buildCard(post) {
    const liked = isLiked(post.id);
    const likes = Number(post.likes) || 0;

    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.id = post.id;

    /* 사진 (누르면 게시물 모달) */
    const photoBtn = document.createElement('button');
    photoBtn.type = 'button';
    photoBtn.className = 'card-photo';
    photoBtn.setAttribute('aria-label', displayName(post) + ' 사진 크게 보기');
    const img = document.createElement('img');
    img.src = post.image_url;
    img.alt = displayName(post) + ' 사진';
    img.loading = 'lazy';
    img.decoding = 'async';
    photoBtn.appendChild(img);

    /* --- 그리드 타일: 사진만 꽉 차게 (+ 호버 하트 수) --- */
    if (state.view === 'grid') {
      const overlay = document.createElement('div');
      overlay.className = 'tile-overlay';
      overlay.setAttribute('aria-hidden', 'true');
      const heart = document.createElement('span');
      heart.className = 'heart';
      heart.textContent = '♥';
      const cnt = document.createElement('span');
      cnt.textContent = String(likes);
      overlay.appendChild(heart);
      overlay.appendChild(cnt);
      card.appendChild(photoBtn);
      card.appendChild(overlay);
      if (state.admin) card.appendChild(buildDeleteBtn(post));
      return card;
    }

    /* --- 피드 카드: 인스타그램 게시물 그대로 --- */
    const head = document.createElement('header');
    head.className = 'card-head';
    const avatar = document.createElement('div');
    avatar.className = 'card-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = 'EDV';
    const headText = document.createElement('div');
    headText.className = 'card-head-text';
    const name = document.createElement('p');
    name.className = 'card-name';
    name.textContent = displayName(post);
    const author = document.createElement('span');
    author.className = 'card-author' + (String(post.author || '').trim() ? '' : ' is-muted');
    author.textContent = displayAuthor(post);
    headText.appendChild(name);
    headText.appendChild(author);
    const time = document.createElement('time');
    time.className = 'card-time';
    time.dateTime = post.created_at;
    time.dataset.ts = post.created_at;
    time.title = fullTime(post.created_at);
    time.textContent = relativeTime(post.created_at);
    head.appendChild(avatar);
    head.appendChild(headText);
    head.appendChild(time);

    const body = document.createElement('div');
    body.className = 'card-body';

    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    likeBtn.className = 'like-btn' + (liked ? ' is-liked' : '');
    likeBtn.dataset.likeId = post.id;
    likeBtn.setAttribute('aria-label', '하트 보내기');
    likeBtn.setAttribute('aria-pressed', liked ? 'true' : 'false');
    likeBtn.appendChild(document.createTextNode(liked ? '♥ ' : '♡ '));
    const cnt = document.createElement('span');
    cnt.className = 'like-count';
    cnt.textContent = String(likes);
    likeBtn.appendChild(cnt);
    body.appendChild(likeBtn);

    const likesLine = document.createElement('p');
    likesLine.className = 'likes-line';
    likesLine.dataset.likesId = post.id;
    likesLine.textContent = '좋아요 ' + likes + '개';
    body.appendChild(likesLine);

    if (post.caption) {
      const cap = document.createElement('p');
      cap.className = 'card-caption';
      cap.dataset.name = displayName(post);
      cap.textContent = post.caption;
      body.appendChild(cap);
    }

    card.appendChild(head);
    card.appendChild(photoBtn);
    card.appendChild(body);

    /* 관리자 모드일 때만 삭제 버튼 */
    if (state.admin) card.appendChild(buildDeleteBtn(post));

    return card;
  }

  function findCard(id) {
    const children = el.gallery.children;
    for (let i = 0; i < children.length; i++) {
      if (children[i].dataset.id === String(id)) return children[i];
    }
    return null;
  }

  function applyLikeToButton(btn, liked, likes) {
    if (!btn) return;
    btn.classList.toggle('is-liked', liked);
    btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
    if (btn.firstChild && btn.firstChild.nodeType === 3) {
      btn.firstChild.nodeValue = liked ? '♥ ' : '♡ ';
    }
    const countEl = btn.querySelector('.like-count');
    if (countEl) countEl.textContent = String(Number(likes) || 0);
  }

  function syncLikeUI(id) {
    const post = state.posts.find(function (p) { return p.id === String(id); });
    if (!post) return;
    const liked = isLiked(post.id);
    document.querySelectorAll('.like-btn[data-like-id]').forEach(function (btn) {
      if (btn.dataset.likeId === post.id) applyLikeToButton(btn, liked, post.likes);
    });
    if (state.lightboxId === post.id) applyLikeToButton(el.lightboxLike, liked, post.likes);
    const likes = Number(post.likes) || 0;
    document.querySelectorAll('.likes-line[data-likes-id]').forEach(function (line) {
      if (line.dataset.likesId === post.id) line.textContent = '좋아요 ' + likes + '개';
    });
    document.querySelectorAll('.gallery .card[data-id]').forEach(function (card) {
      if (card.dataset.id !== post.id) return;
      const ov = card.querySelector('.tile-overlay span:last-child');
      if (ov) ov.textContent = String(likes);
    });
    if (state.lightboxId === post.id && el.lightboxLikesText) {
      el.lightboxLikesText.textContent = '좋아요 ' + likes + '개';
    }
    updateStats();
  }

  /* ============================================================
   * 좋아요(하트) 보내기
   * ============================================================ */
  async function remoteLike(post) {
    // 1순위: mallang_like RPC (likes + 1 만 안전하게)
    const rpcRes = await fetch(SUPABASE_URL + '/rest/v1/rpc/mallang_like', {
      method: 'POST',
      headers: restHeaders({ 'Content-Type': 'application/json', 'Accept': 'application/json' }),
      body: JSON.stringify({ post_id: post.id })
    });
    if (rpcRes.ok) {
      const data = await rpcRes.json();
      const num = Array.isArray(data) ? Number(data[0]) : Number(data);
      if (isFinite(num)) return num;
    } else {
      console.warn('[mallang] mallang_like RPC 실패 → PATCH 재시도', rpcRes.status, await safeText(rpcRes));
    }

    // 2순위: PATCH (RLS update 정책이 없으면 실패할 수 있어요)
    const patchRes = await fetch(SUPABASE_URL + '/rest/v1/' + TABLE + '?id=eq.' + encodeURIComponent(post.id), {
      method: 'PATCH',
      headers: restHeaders({ 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
      body: JSON.stringify({ likes: post.likes })
    });
    if (!patchRes.ok) {
      console.error('[mallang] like PATCH failed', patchRes.status, await safeText(patchRes));
      throw new Error('like failed');
    }
    const rows = await patchRes.json();
    const row = Array.isArray(rows) ? rows[0] : null;
    return row ? Number(row.likes) : post.likes;
  }

  async function handleLike(id) {
    const post = state.posts.find(function (p) { return p.id === String(id); });
    if (!post) return;
    if (isLiked(post.id)) {
      toast('이미 하트를 눌렀어요! 💛');
      return;
    }

    likedSet.add(post.id);
    writeLikedSet();
    post.likes = (Number(post.likes) || 0) + 1;
    syncLikeUI(post.id);

    try {
      if (IS_REMOTE) {
        const serverLikes = await remoteLike(post);
        if (typeof serverLikes === 'number' && isFinite(serverLikes)) post.likes = serverLikes;
      } else {
        try {
          const trimmed = persistLocalPosts();
          if (trimmed > 0) renderGallery();
        } catch (e) { /* 좋아요 저장 실패는 무시 */ }
      }
      syncLikeUI(post.id);
    } catch (err) {
      console.error('[mallang] 좋아요 실패', err);
      likedSet.delete(post.id);
      writeLikedSet();
      post.likes = Math.max(0, (Number(post.likes) || 1) - 1);
      syncLikeUI(post.id);
      toast('하트를 보내지 못했어요. 다시 눌러 주세요');
    }
  }

  /* ============================================================
   * 사진 리사이즈 / 압축 (긴 변 1200px, JPEG 0.8)
   * ============================================================ */
  function loadImageSource(file) {
    return new Promise(function (resolve, reject) {
      function fallback() {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = function () {
          URL.revokeObjectURL(url);
          reject(userError('사진을 읽지 못했어요. 다른 사진으로 시도해 주세요.'));
        };
        img.src = url;
      }
      if (typeof createImageBitmap === 'function') {
        createImageBitmap(file, { imageOrientation: 'from-image' })
          .then(resolve)
          .catch(fallback);
      } else {
        fallback();
      }
    });
  }

  async function compressImage(file) {
    const source = await loadImageSource(file);
    const sw = source.width || source.naturalWidth;
    const sh = source.height || source.naturalHeight;
    if (!sw || !sh) throw userError('사진을 읽지 못했어요. 다른 사진으로 시도해 주세요.');

    const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw userError('이 브라우저에서는 사진 변환을 지원하지 않아요.');
    ctx.fillStyle = '#ffffff';        // JPEG 은 투명을 못 담아서 흰 배경으로
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    if (typeof source.close === 'function') source.close();

    const blob = await new Promise(function (resolve) {
      canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY);
    });
    if (!blob) throw userError('사진을 변환하지 못했어요. 다른 사진으로 시도해 주세요.');
    return blob;
  }

  function blobToDataURL(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(userError('사진을 읽지 못했어요.')); };
      reader.readAsDataURL(blob);
    });
  }

  /* ============================================================
   * 업로드
   * ============================================================ */
  async function createLocalPost(blob, fields) {
    const dataUrl = await blobToDataURL(blob);
    const rand = Math.random().toString(36).slice(2, 8);
    return {
      id: 'local-' + Date.now() + '-' + rand,
      image_path: null,
      image_url: dataUrl,
      author: fields.author,
      mallang_name: fields.mallang_name,
      caption: fields.caption,
      likes: 0,
      created_at: new Date().toISOString()
    };
  }

  async function uploadRemote(blob, fields) {
    const uid = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : (Date.now() + '-' + Math.random().toString(36).slice(2, 10));
    const path = uid + '.jpg';

    /* 1) Storage 업로드 */
    let upRes;
    try {
      upRes = await fetch(SUPABASE_URL + '/storage/v1/object/' + BUCKET + '/' + path, {
        method: 'POST',
        headers: restHeaders({
          'Content-Type': 'image/jpeg',
          'cache-control': '3600',
          'x-upsert': 'false'
        }),
        body: blob
      });
    } catch (netErr) {
      throw userError('인터넷 연결을 확인하고 다시 시도해 주세요.', netErr);
    }
    if (!upRes.ok) {
      console.error('[mallang] storage upload failed', upRes.status, await safeText(upRes));
      throw userError(upRes.status === 413
        ? '사진 용량이 너무 커요. 조금 작은 사진으로 시도해 주세요.'
        : '사진 업로드에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }

    /* 2) 게시글 행 추가 */
    let insRes;
    try {
      insRes = await fetch(SUPABASE_URL + '/rest/v1/' + TABLE, {
        method: 'POST',
        headers: restHeaders({ 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
        body: JSON.stringify({
          image_path: path,
          author: fields.author || null,
          mallang_name: fields.mallang_name || null,
          caption: fields.caption || null
        })
      });
    } catch (netErr) {
      throw userError('인터넷 연결을 확인하고 다시 시도해 주세요.', netErr);
    }
    if (!insRes.ok) {
      console.error('[mallang] insert failed', insRes.status, await safeText(insRes),
        '(사진 파일이 Storage 에 남아 있을 수 있어요 → 대시보드에서 정리)');
      throw userError('게시글 저장에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }
    const rows = await insRes.json();
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row || !row.id) throw userError('게시글 저장에 실패했어요. 잠시 후 다시 시도해 주세요.');
    return normalizeRemote(row);
  }

  function updateSubmitUI() {
    el.submitBtn.disabled = state.uploading || !state.pendingBlob;
    el.submitLabel.textContent = state.uploading ? '올리는 중...' : '말랑이 올리기';
  }

  function setPickerBusy(busy) {
    el.pickAlbumBtn.disabled = busy;
    el.pickCameraBtn.disabled = busy;
    el.pickAlbumBtn.style.opacity = busy ? '0.5' : '';
    el.pickCameraBtn.style.opacity = busy ? '0.5' : '';
  }

  function showFormError(message) {
    el.formError.textContent = message;
    el.formError.hidden = false;
  }

  function hideFormError() {
    el.formError.textContent = '';
    el.formError.hidden = true;
  }

  async function handlePickedFile(file) {
    if (state.uploading) return;
    hideFormError();
    if (!file) return;
    if (file.type && !file.type.startsWith('image/')) {
      showFormError('사진 파일만 올릴 수 있어요.');
      return;
    }
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      showFormError('사진이 너무 커요. ' + MAX_FILE_MB + 'MB 이하 사진을 골라 주세요.');
      return;
    }

    setPickerBusy(true);
    try {
      const blob = await compressImage(file);
      state.pendingBlob = blob;
      if (state.pendingPreviewUrl) URL.revokeObjectURL(state.pendingPreviewUrl);
      state.pendingPreviewUrl = URL.createObjectURL(blob);
      el.photoPreview.src = state.pendingPreviewUrl;
      el.photoPreview.hidden = false;
      el.photoEmpty.hidden = true;
      el.photoZone.classList.add('has-photo');
    } catch (err) {
      console.error('[mallang] 사진 처리 실패', err);
      showFormError(err && err.userMessage ? err.userMessage : '사진을 읽지 못했어요. 다른 사진으로 시도해 주세요.');
      if (!state.pendingBlob) {
        el.photoZone.classList.remove('has-photo');
        el.photoEmpty.hidden = false;
      }
    } finally {
      setPickerBusy(false);
      updateSubmitUI();
    }
  }

  function onFileInputChange(e) {
    const input = e.target;
    const file = input.files && input.files[0];
    input.value = '';       // 같은 사진을 다시 고를 수 있게 초기화
    if (file) handlePickedFile(file);
  }

  function resetUploadForm() {
    el.uploadForm.reset();
    if (state.pendingPreviewUrl) {
      URL.revokeObjectURL(state.pendingPreviewUrl);
      state.pendingPreviewUrl = null;
    }
    state.pendingBlob = null;
    state.uploading = false;
    el.photoPreview.hidden = true;
    el.photoPreview.removeAttribute('src');
    el.photoEmpty.hidden = false;
    el.photoZone.classList.remove('has-photo');
    hideFormError();
    updateSubmitUI();
  }

  function openUpload() {
    if (state.uploading || state.lightboxId) return;
    state.lastFocusUpload = document.activeElement;
    state.uploadOpen = true;
    el.uploadBackdrop.hidden = false;
    refreshScrollLock();
    setTimeout(function () {
      if (state.uploadOpen) {
        try { el.pickAlbumBtn.focus({ preventScroll: true }); } catch (e) { /* 무시 */ }
      }
    }, 60);
  }

  function closeUpload() {
    if (state.uploading || !state.uploadOpen) return;
    state.uploadOpen = false;
    el.uploadBackdrop.hidden = true;
    refreshScrollLock();
    resetUploadForm();
    const target = state.lastFocusUpload;
    state.lastFocusUpload = null;
    if (target && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); } catch (e) { /* 무시 */ }
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (state.uploading) return;
    hideFormError();
    if (!state.pendingBlob) {
      showFormError('사진을 먼저 골라 주세요! 📸');
      return;
    }

    const fields = {
      author: el.inputAuthor.value.trim().slice(0, 20),
      mallang_name: el.inputMallangName.value.trim().slice(0, 20),
      caption: el.inputCaption.value.trim().slice(0, 40)
    };

    state.uploading = true;
    updateSubmitUI();

    try {
      const post = IS_REMOTE
        ? await uploadRemote(state.pendingBlob, fields)
        : await createLocalPost(state.pendingBlob, fields);

      state.posts.unshift(post);

      let trimmed = 0;
      if (!IS_REMOTE) {
        try {
          trimmed = persistLocalPosts();
        } catch (err) {
          state.posts = state.posts.filter(function (p) { return p.id !== post.id; });
          throw err;
        }
      }

      state.uploading = false;
      updateSubmitUI();
      state.sort = 'new';
      syncTabs();
      closeUpload();
      renderGallery();

      const newCard = findCard(post.id);
      if (newCard) {
        newCard.classList.add('is-new', 'card-in');
        setTimeout(function () {
          try { newCard.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e2) { /* 무시 */ }
        }, 80);
      }
      if (state.lightboxId) renderLightbox();

      toast(trimmed > 0
        ? '말랑이가 올라갔어요! 🎉 (미리보기 공간이 가득 차 오래된 사진은 정리했어요)'
        : '말랑이가 올라갔어요! 🎉');
    } catch (err) {
      console.error('[mallang] 업로드 실패', err);
      state.uploading = false;
      updateSubmitUI();
      showFormError(err && err.userMessage ? err.userMessage : '업로드에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  /* ============================================================
   * 라이트박스 (크게 보기)
   * ============================================================ */
  function refreshScrollLock() {
    const locked = Boolean(state.uploadOpen) || Boolean(state.lightboxId);
    document.documentElement.classList.toggle('no-scroll', locked);
    document.body.classList.toggle('modal-open', Boolean(state.uploadOpen));
  }

  function renderLightbox() {
    const posts = sortedPosts();
    const idx = posts.findIndex(function (p) { return p.id === state.lightboxId; });
    if (idx < 0) { closeLightbox(); return; }
    const post = posts[idx];

    el.lightboxImg.src = post.image_url;
    el.lightboxImg.alt = displayName(post) + ' 사진';
    el.lightboxCount.textContent = (idx + 1) + ' / ' + posts.length;
    el.lightboxName.textContent = displayName(post);

    if (post.caption) {
      el.lightboxCaption.textContent = post.caption;
      el.lightboxCaption.hidden = false;
    } else {
      el.lightboxCaption.textContent = '';
      el.lightboxCaption.hidden = true;
    }

    el.lightboxAuthor.textContent = displayAuthor(post);
    el.lightboxTime.dateTime = post.created_at;
    el.lightboxTime.dataset.ts = post.created_at;
    el.lightboxTime.title = fullTime(post.created_at);
    el.lightboxTime.textContent = relativeTime(post.created_at);

    el.lightboxLike.dataset.likeId = post.id;
    applyLikeToButton(el.lightboxLike, isLiked(post.id), post.likes);
    if (el.lightboxLikesText) el.lightboxLikesText.textContent = '좋아요 ' + (Number(post.likes) || 0) + '개';

    const multi = posts.length > 1;
    el.lightboxPrev.hidden = !multi;
    el.lightboxNext.hidden = !multi;
    el.lightboxDelete.hidden = !state.admin;
  }

  function openLightbox(id) {
    // 업로드 직후 뜬 토스트가 사진 정보 카드를 가리지 않게 정리
    clearTimeout(toastTimer);
    el.toast.classList.remove('is-show');
    el.toast.hidden = true;

    state.lastFocusLightbox = document.activeElement;
    state.lightboxId = String(id);
    el.lightbox.hidden = false;
    refreshScrollLock();
    renderLightbox();
    setTimeout(function () {
      if (state.lightboxId) {
        try { el.lightboxClose.focus({ preventScroll: true }); } catch (e) { /* 무시 */ }
      }
    }, 40);
  }

  function closeLightbox() {
    if (!state.lightboxId) return;
    state.lightboxId = null;
    el.lightbox.hidden = true;
    el.lightboxImg.removeAttribute('src');
    refreshScrollLock();
    const target = state.lastFocusLightbox;
    state.lastFocusLightbox = null;
    if (target && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); } catch (e) { /* 무시 */ }
    }
  }

  function stepLightbox(dir) {
    if (!state.lightboxId) return;
    const posts = sortedPosts();
    if (posts.length < 2) return;
    const cur = posts.findIndex(function (p) { return p.id === state.lightboxId; });
    const next = (cur + dir + posts.length) % posts.length;
    state.lightboxId = posts[next].id;
    renderLightbox();
  }

  /* ============================================================
   * 삭제 (관리자 모드)
   * ============================================================ */
  function onAdminClick() {
    if (state.admin) {
      state.admin = false;
      el.adminBtn.textContent = '관리자';
      toast('관리자 모드를 껐어요');
      renderGallery();
      if (state.lightboxId) renderLightbox();
      return;
    }
    const pin = window.prompt('관리자 비밀번호를 입력해 주세요');
    if (pin === null) return;
    if (pin.trim() === ADMIN_PIN) {
      state.admin = true;
      el.adminBtn.textContent = '관리자 끄기';
      toast('관리자 모드 ON · 삭제 버튼이 보여요');
      renderGallery();
      if (state.lightboxId) renderLightbox();
    } else {
      toast('비밀번호가 맞지 않아요');
    }
  }

  async function deletePost(id) {
    const post = state.posts.find(function (p) { return p.id === String(id); });
    if (!post) return;
    if (!window.confirm('‘' + displayName(post) + '’ 말랑이를 정말 삭제할까요?')) return;

    const before = sortedPosts();
    const idxBefore = before.findIndex(function (p) { return p.id === post.id; });

    try {
      if (IS_REMOTE) {
        const delRes = await fetch(SUPABASE_URL + '/rest/v1/' + TABLE + '?id=eq.' + encodeURIComponent(post.id), {
          method: 'DELETE',
          headers: restHeaders({ 'Prefer': 'return=minimal' })
        });
        if (!delRes.ok) {
          console.error('[mallang] delete row failed', delRes.status, await safeText(delRes));
          toast('삭제 권한이 없어요 · Supabase 대시보드에서 지워 주세요');
          return;
        }
        if (post.image_path) {
          const fileRes = await fetch(SUPABASE_URL + '/storage/v1/object/' + BUCKET + '/' + post.image_path.split('/').map(encodeURIComponent).join('/'), {
            method: 'DELETE',
            headers: restHeaders()
          });
          if (!fileRes.ok) {
            console.warn('[mallang] storage delete failed (row deleted)', fileRes.status);
            toast('글은 지웠어요 · 사진 파일은 Storage 대시보드에서 지워 주세요');
          }
        }
        state.posts = state.posts.filter(function (p) { return p.id !== post.id; });
      } else {
        state.posts = state.posts.filter(function (p) { return p.id !== post.id; });
        try { persistLocalPosts(); } catch (e) { console.warn('[mallang] local save failed after delete', e); }
      }

      if (state.lightboxId === post.id) {
        const after = sortedPosts();
        if (after.length) {
          const nextIdx = Math.min(Math.max(idxBefore, 0), after.length - 1);
          state.lightboxId = after[nextIdx].id;
          renderLightbox();
        } else {
          closeLightbox();
        }
      }
      renderGallery();
      toast('말랑이를 삭제했어요');
    } catch (err) {
      console.error('[mallang] 삭제 실패', err);
      toast('삭제하지 못했어요. 잠시 후 다시 시도해 주세요');
    }
  }

  /* ============================================================
   * 공유 (QR용 간단 링크 공유 / 복사)
   * ============================================================ */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fallback */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  function initShare() {
    const url = location.origin + location.pathname;
    el.shareUrl.textContent = url;
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    const canShare = isMobile && typeof navigator.share === 'function';
    el.shareBtn.textContent = canShare ? '공유하기' : '링크 복사';

    el.shareBtn.addEventListener('click', async function () {
      if (canShare) {
        try {
          await navigator.share({
            title: '말랑학개론 · 말랑이 자랑 게시판',
            text: '내 말랑이도 자랑하러 가요! 🟡',
            url: url
          });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      const ok = await copyText(url);
      toast(ok ? '링크를 복사했어요! 친구에게 붙여넣어 주세요 🔗' : '복사에 실패했어요. 주소를 길게 눌러 복사해 주세요.');
    });
  }

  /* ============================================================
   * 토스트 / 시간 라벨
   * ============================================================ */
  function toast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    void el.toast.offsetWidth;   // 애니메이션 재시작
    el.toast.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.classList.remove('is-show');
      setTimeout(function () {
        if (!el.toast.classList.contains('is-show')) el.toast.hidden = true;
      }, 220);
    }, 2400);
  }

  function updateTimeLabels() {
    document.querySelectorAll('time[data-ts]').forEach(function (node) {
      node.textContent = relativeTime(node.dataset.ts);
    });
  }

  /* ============================================================
   * 이벤트
   * ============================================================ */
  function onGalleryClick(e) {
    const delBtn = e.target.closest('.card-del');
    if (delBtn) { deletePost(delBtn.dataset.delId); return; }

    const likeBtn = e.target.closest('.like-btn');
    if (likeBtn) { handleLike(likeBtn.dataset.likeId); return; }

    const photoBtn = e.target.closest('.card-photo');
    if (photoBtn) {
      const card = photoBtn.closest('.card');
      if (card) openLightbox(card.dataset.id);
    }
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      if (state.lightboxId) { closeLightbox(); return; }
      if (state.uploadOpen) { closeUpload(); return; }
    }
    if (state.lightboxId && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      stepLightbox(e.key === 'ArrowRight' ? 1 : -1);
    }
  }

  function bindEvents() {
    document.querySelectorAll('[data-open-upload]').forEach(function (btn) {
      btn.addEventListener('click', openUpload);
    });

    document.querySelectorAll('.tab[data-sort]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        if (state.sort === tab.dataset.sort) return;
        state.sort = tab.dataset.sort;
        syncTabs();
        renderGallery();
      });
    });

    document.querySelectorAll('.view-btn[data-view]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (state.view === btn.dataset.view) return;
        state.view = btn.dataset.view;
        syncView();
        renderGallery();
      });
    });

    el.refreshBtn.addEventListener('click', function () { loadPosts({ manual: true }); });
    el.retryBtn.addEventListener('click', function () { loadPosts({}); });
    el.gallery.addEventListener('click', onGalleryClick);
    el.adminBtn.addEventListener('click', onAdminClick);

    /* 업로드 시트 */
    el.sheetClose.addEventListener('click', closeUpload);
    el.uploadBackdrop.addEventListener('click', function (e) {
      if (e.target === el.uploadBackdrop) closeUpload();
    });
    el.pickAlbumBtn.addEventListener('click', function () { if (!state.uploading) el.fileAlbum.click(); });
    el.pickCameraBtn.addEventListener('click', function () { if (!state.uploading) el.fileCamera.click(); });
    el.fileAlbum.addEventListener('change', onFileInputChange);
    el.fileCamera.addEventListener('change', onFileInputChange);
    el.uploadForm.addEventListener('submit', handleSubmit);

    /* 라이트박스 */
    el.lightboxClose.addEventListener('click', closeLightbox);
    el.lightboxPrev.addEventListener('click', function () { stepLightbox(-1); });
    el.lightboxNext.addEventListener('click', function () { stepLightbox(1); });
    el.lightboxLike.addEventListener('click', function () { if (state.lightboxId) handleLike(state.lightboxId); });
    el.lightboxDelete.addEventListener('click', function () { if (state.lightboxId) deletePost(state.lightboxId); });
    el.lightbox.addEventListener('click', function (e) {
      if (e.target === el.lightbox) closeLightbox();
    });

    /* 라이트박스 좌우 스와이프 */
    let startX = 0, startY = 0, tracking = false;
    el.lightboxStage.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      tracking = true;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }, { passive: true });
    el.lightboxStage.addEventListener('touchend', function (e) {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        stepLightbox(dx < 0 ? 1 : -1);
      }
    }, { passive: true });

    document.addEventListener('keydown', onKeyDown);
  }

  /* ============================================================
   * 시작
   * ============================================================ */
  function init() {
    cacheEls();
    likedSet = readLikedSet();

    /* 미리보기(로컬) / 실시간(Supabase) 모드 표시 */
    el.previewBar.hidden = IS_REMOTE;
    if (!IS_REMOTE) {
      el.noticeStorageNote.textContent = '지금은 미리보기 모드라 올린 사진이 이 기기에만 저장돼요.';
    } else {
      el.noticeStorageNote.textContent = '올린 사진은 이 게시판 갤러리에 공개돼요.';
    }

    /* 관리자 기능은 adminPin 이 설정돼 있을 때만 노출 */
    if (ADMIN_PIN) el.adminBtn.hidden = false;

    initShare();
    bindEvents();
    syncTabs();
    syncView();
    updateStats();
    loadPosts({});

    if (IS_REMOTE) {
      /* 15초마다(화면이 보일 때만) 새 글·새 하트 자동 반영 */
      setInterval(function () {
        if (document.visibilityState === 'visible' && !state.uploading && !state.uploadOpen) {
          loadPosts({ silent: true });
        }
      }, POLL_MS);
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && !state.uploading && !state.uploadOpen) {
          loadPosts({ silent: true });
        }
      });
    } else {
      /* 다른 탭에서 미리보기에 올린 글도 반영 */
      window.addEventListener('storage', function (e) {
        if (e.key === LOCAL_KEY) {
          state.posts = loadLocalPosts();
          renderGallery();
          if (state.lightboxId) renderLightbox();
        } else if (e.key === LIKED_KEY) {
          likedSet = readLikedSet();
          renderGallery();
          if (state.lightboxId) renderLightbox();
        }
      });
    }

    setInterval(updateTimeLabels, 60000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
