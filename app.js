/* ==========================================================================
   한백고 방생이 (한백고등학교 방송부 영상 아카이브) 메인 스크립트
   - 로컬에서 index.html을 직접 열 때도 미리보기가 바로 동작하도록 일반 스크립트로 구성
   - Firebase 연결 정보를 입력하면 Authentication + Firestore CDN(13.5.1)을 동적으로 로드
   - 일반 사용자(학생): 조회, 실시간 검색, 다중 카테고리 필터, 정렬, 모달 재생
   - 방송부 관리자(로그인 후): 영상·카테고리·플레이리스트 전체 관리
   ========================================================================== */

// Firebase CDN 고정 버전 주소 (실제 연결 설정이 입력된 경우에만 동적 로드)
const FIREBASE_CDN_VERSION = '13.5.1';
let fb = null; // 동적 로드된 Firebase SDK 함수 보관 객체

/* --------------------------------------------------------------------------
   1. Firebase 연결 설정 (★ 배포 전 반드시 아래 값을 본인 프로젝트 값으로 교체)
   - Firebase Console > 프로젝트 설정 > 내 앱(웹)에서 복사해 붙여 넣으세요.
   - 주의: Firestore 보안 규칙에서 쓰기/수정/삭제는 반드시 공용 관리자 이메일만
           허용하도록 설정해 주세요. (자세한 방법은 README.md 참고)
   -------------------------------------------------------------------------- */
const firebaseConfig = {
  apiKey: 'AIzaSyBtR2U4-CrLLTcag6wH00HpszN7ls9EXmw',
  authDomain: 'hanbaek-bangsaengi.firebaseapp.com',
  projectId: 'hanbaek-bangsaengi',
  storageBucket: 'hanbaek-bangsaengi.firebasestorage.app',
  messagingSenderId: '686099419028',
  appId: '1:686099419028:web:42e90b1b3c025f05774981'
};

// 기본으로 자동 생성할 카테고리 목록 (DB가 완전히 비어 있고 관리자 로그인 시 1회 실행)
const DEFAULT_CATEGORIES = ['체육대회', '홍보영상', '한백제'];

/* --------------------------------------------------------------------------
   (선택) YouTube Data API v3 키
   - 비워 두면 공식 유튜브 정보 API(oEmbed)로 영상 '제목'을 자동 입력해요.
   - 여기에 YouTube Data API v3 키를 넣으면 '제목'과 정확한 '업로드 날짜(연·월·일)'를
     함께 자동으로 채워 줘요. (Google Cloud Console에서 도메인 제한 권장)
   -------------------------------------------------------------------------- */
const YOUTUBE_API_KEY = '';

// 테마 저장 키 및 허용된 유튜브 호스트 목록
const THEME_STORAGE_KEY = 'hbbs-theme';
const CATEGORY_TONE_COUNT = 8;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
]);

/* --------------------------------------------------------------------------
   2. 앱 상태 관리
   -------------------------------------------------------------------------- */
const state = {
  firebaseReady: false,
  auth: null,
  db: null,

  // 연결 설정 전 레이아웃·스켈레톤 검수용 미리보기 모드 여부
  previewMode: false,

  // 현재 로그인한 관리자 정보 (로그아웃 상태면 null)
  user: null,
  defaultInitAttempted: false,

  // Firestore에서 불러온 원본 데이터
  categories: [], // { id, name, order }
  videos: [],     // { id, youtubeId, title, uploadDate, categoryIds, createdAt }
  playlists: [],  // { id, title, description, videoIds, createdAt }

  // 로딩 및 오류 상태
  loading: true,
  loadError: '',

  // 화면 전환 및 필터 상태
  activeView: 'videos', // 'videos' | 'playlists' | 'admin'
  activeAdminTab: 'videos', // 'videos' | 'categories' | 'playlists'
  searchQuery: '',
  selectedCategoryIds: new Set(),
  sortOrder: 'newest', // 'newest' | 'oldest'
  adminVideoSearch: '',
  playlistPickerSearch: '',

  // 편집 중인 항목 상태
  editingVideoId: null,
  videoFormCategoryIds: new Set(),
  editingCategoryId: null,
  editingPlaylistId: null,
  playlistFormVideoIds: [],

  // 유튜브 링크 메타데이터 자동 채우기 상태
  lastFetchedYoutubeId: '',
  lastAutoTitle: '',
  lastAutoDate: '',
  detectedTitleYear: null,
  metaFetchTimer: null,
  metaFetchController: null,

  // 재생 모달 상태
  player: {
    open: false,
    mode: 'videos', // 'videos' | 'playlist'
    playlistId: null,
    currentVideoId: null,
    queue: [],
  },

  // 커스텀 드롭다운 & 달력 상태
  sortDropdownOpen: false,
  datePickerOpen: false,
  calViewYear: new Date().getFullYear(),
  calViewMonth: new Date().getMonth(), // 0~11

  // 모달 닫은 뒤 키보드 포커스를 돌려놓을 요소
  lastFocusedElement: null,
  confirmResolver: null,
};

/* --------------------------------------------------------------------------
   3. DOM 요소 참조
   -------------------------------------------------------------------------- */
const el = {
  // 헤더 & 공통
  brandHomeBtn: document.getElementById('brand-home-btn'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  openLoginBtn: document.getElementById('open-login-btn'),
  adminHeaderControls: document.getElementById('admin-header-controls'),
  openAdminBtn: document.getElementById('open-admin-btn'),
  logoutBtn: document.getElementById('logout-btn'),
  configNotice: document.getElementById('config-notice'),
  replaySkeletonBtn: document.getElementById('replay-skeleton-btn'),

  // 요약 헤더 & 탭
  archiveOverview: document.getElementById('archive-overview'),
  statVideoCount: document.getElementById('stat-video-count'),
  statPlaylistCount: document.getElementById('stat-playlist-count'),
  statCategoryCount: document.getElementById('stat-category-count'),
  categoryBreakdown: document.getElementById('category-breakdown'),
  breakdownBar: document.getElementById('breakdown-bar'),
  breakdownLegend: document.getElementById('breakdown-legend'),
  mainTabsWrap: document.getElementById('main-tabs-wrap'),
  tabVideos: document.getElementById('tab-videos'),
  tabPlaylists: document.getElementById('tab-playlists'),

  // 모바일 하단 내비게이션 & 바텀시트 배경
  mobileTabVideos: document.getElementById('mobile-tab-videos'),
  mobileTabPlaylists: document.getElementById('mobile-tab-playlists'),
  mobileTabAdmin: document.getElementById('mobile-tab-admin'),
  sheetBackdrop: document.getElementById('sheet-backdrop'),

  // 전체 영상 뷰
  viewVideos: document.getElementById('view-videos'),
  videoSearchInput: document.getElementById('video-search-input'),
  clearSearchBtn: document.getElementById('clear-search-btn'),
  sortDropdown: document.getElementById('sort-dropdown'),
  sortDropdownTrigger: document.getElementById('sort-dropdown-trigger'),
  sortDropdownLabel: document.getElementById('sort-dropdown-label'),
  sortDropdownMenu: document.getElementById('sort-dropdown-menu'),
  categoryFilterList: document.getElementById('category-filter-list'),
  videoResultsCount: document.getElementById('video-results-count'),
  resetFiltersBtn: document.getElementById('reset-filters-btn'),
  videoGrid: document.getElementById('video-grid'),
  videoStateBox: document.getElementById('video-state-box'),

  // 플레이리스트 뷰
  viewPlaylists: document.getElementById('view-playlists'),
  playlistResultsCount: document.getElementById('playlist-results-count'),
  playlistGrid: document.getElementById('playlist-grid'),
  playlistStateBox: document.getElementById('playlist-state-box'),

  // 관리자 패널 뷰
  viewAdmin: document.getElementById('view-admin'),
  adminUserEmail: document.getElementById('admin-user-email'),
  backToArchiveBtn: document.getElementById('back-to-archive-btn'),
  adminTabVideos: document.getElementById('admin-tab-videos'),
  adminTabCategories: document.getElementById('admin-tab-categories'),
  adminTabPlaylists: document.getElementById('admin-tab-playlists'),
  adminPanelVideos: document.getElementById('admin-panel-videos'),
  adminPanelCategories: document.getElementById('admin-panel-categories'),
  adminPanelPlaylists: document.getElementById('admin-panel-playlists'),

  // 관리자: 영상 폼 · 목록
  videoForm: document.getElementById('video-form'),
  videoFormTitle: document.getElementById('video-form-title'),
  videoFormCancelBtn: document.getElementById('video-form-cancel-btn'),
  videoUrlInput: document.getElementById('video-url-input'),
  videoUrlPreview: document.getElementById('video-url-preview'),
  videoPreviewImg: document.getElementById('video-preview-img'),
  videoPreviewId: document.getElementById('video-preview-id'),
  videoFetchStatus: document.getElementById('video-fetch-status'),
  videoRefetchBtn: document.getElementById('video-refetch-btn'),
  videoYearApplyBtn: document.getElementById('video-year-apply-btn'),
  videoTitleInput: document.getElementById('video-title-input'),
  datePicker: document.getElementById('date-picker'),
  videoDateInput: document.getElementById('video-date-input'),
  datePickerToggle: document.getElementById('date-picker-toggle'),
  datePickerPopover: document.getElementById('date-picker-popover'),
  calPrevYear: document.getElementById('cal-prev-year'),
  calPrevMonth: document.getElementById('cal-prev-month'),
  calNextMonth: document.getElementById('cal-next-month'),
  calNextYear: document.getElementById('cal-next-year'),
  calMonthLabel: document.getElementById('cal-month-label'),
  calDaysGrid: document.getElementById('cal-days-grid'),
  calTodayBtn: document.getElementById('cal-today-btn'),
  calCloseBtn: document.getElementById('cal-close-btn'),
  videoFormCategories: document.getElementById('video-form-categories'),
  videoFormCatEmpty: document.getElementById('video-form-cat-empty'),
  videoFormError: document.getElementById('video-form-error'),
  videoFormSubmitBtn: document.getElementById('video-form-submit-btn'),
  adminVideoCount: document.getElementById('admin-video-count'),
  adminVideoSearch: document.getElementById('admin-video-search'),
  adminVideoList: document.getElementById('admin-video-list'),

  // 관리자: 카테고리
  categoryAddForm: document.getElementById('category-add-form'),
  categoryNameInput: document.getElementById('category-name-input'),
  categoryAddBtn: document.getElementById('category-add-btn'),
  categoryFormError: document.getElementById('category-form-error'),
  adminCategoryList: document.getElementById('admin-category-list'),

  // 관리자: 플레이리스트
  playlistForm: document.getElementById('playlist-form'),
  playlistFormTitle: document.getElementById('playlist-form-title'),
  playlistFormCancelBtn: document.getElementById('playlist-form-cancel-btn'),
  playlistTitleInput: document.getElementById('playlist-title-input'),
  playlistDescInput: document.getElementById('playlist-desc-input'),
  playlistSelectedCount: document.getElementById('playlist-selected-count'),
  playlistSelectedList: document.getElementById('playlist-selected-list'),
  playlistPickerSearch: document.getElementById('playlist-picker-search'),
  playlistPickerList: document.getElementById('playlist-picker-list'),
  playlistFormError: document.getElementById('playlist-form-error'),
  playlistFormSubmitBtn: document.getElementById('playlist-form-submit-btn'),
  adminPlaylistCount: document.getElementById('admin-playlist-count'),
  adminPlaylistList: document.getElementById('admin-playlist-list'),

  // 재생 모달
  playerModal: document.getElementById('player-modal'),
  playerContextBadge: document.getElementById('player-context-badge'),
  playerCloseBtn: document.getElementById('player-close-btn'),
  playerIframe: document.getElementById('player-iframe'),
  playerMockSlate: document.getElementById('player-mock-slate'),
  playerMockImg: document.getElementById('player-mock-img'),
  playerModalTitle: document.getElementById('player-modal-title'),
  playerCategories: document.getElementById('player-categories'),
  playerDate: document.getElementById('player-date'),
  playerPlaylistDesc: document.getElementById('player-playlist-desc'),
  playerNavControls: document.getElementById('player-nav-controls'),
  playerPrevBtn: document.getElementById('player-prev-btn'),
  playerNextBtn: document.getElementById('player-next-btn'),
  playerYoutubeLink: document.getElementById('player-youtube-link'),
  playerSideTitle: document.getElementById('player-side-title'),
  playerSideCount: document.getElementById('player-side-count'),
  playerSideList: document.getElementById('player-side-list'),

  // 로그인 모달
  loginModal: document.getElementById('login-modal'),
  loginCloseBtn: document.getElementById('login-close-btn'),
  loginForm: document.getElementById('login-form'),
  loginEmailInput: document.getElementById('login-email-input'),
  loginPasswordInput: document.getElementById('login-password-input'),
  togglePasswordBtn: document.getElementById('toggle-password-btn'),
  loginError: document.getElementById('login-error'),
  loginCancelBtn: document.getElementById('login-cancel-btn'),
  loginSubmitBtn: document.getElementById('login-submit-btn'),

  // 확인 대화상자
  confirmModal: document.getElementById('confirm-modal'),
  confirmModalTitle: document.getElementById('confirm-modal-title'),
  confirmModalDesc: document.getElementById('confirm-modal-desc'),
  confirmCancelBtn: document.getElementById('confirm-cancel-btn'),
  confirmOkBtn: document.getElementById('confirm-ok-btn'),

  // 토스트
  toastContainer: document.getElementById('toast-container'),
};

/* --------------------------------------------------------------------------
   4. 공통 유틸리티 (SVG 아이콘, 유튜브 ID 파싱, 썸네일 깨짐 방지, 날짜·토스트)
   -------------------------------------------------------------------------- */

/**
 * 일관된 선 아이콘(SVG) 요소를 안전하게 생성합니다.
 */
function createSvgIcon(paths, options = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', options.fill || 'none');
  svg.setAttribute('stroke', options.stroke || 'currentColor');
  svg.setAttribute('stroke-width', String(options.strokeWidth || 2));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (options.className) {
    svg.setAttribute('class', options.className);
  }
  paths.forEach((def) => {
    const node = document.createElementNS(ns, def.tag || 'path');
    Object.entries(def).forEach(([key, val]) => {
      if (key !== 'tag') node.setAttribute(key, String(val));
    });
    svg.appendChild(node);
  });
  return svg;
}

const ICONS = {
  playFill: () => createSvgIcon([{ tag: 'polygon', points: '6 4 20 12 6 20 6 4', fill: 'currentColor', stroke: 'none' }]),
  check: () => createSvgIcon([{ d: 'M20 6 9 17l-5-5' }], { className: 'chip-check', strokeWidth: 2.5 }),
  edit: () => createSvgIcon([{ d: 'M12 20h9' }, { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z' }]),
  trash: () => createSvgIcon([
    { d: 'M3 6h18' },
    { d: 'M8 6V4h8v2' },
    { d: 'M19 6l-1 14H6L5 6' },
    { d: 'M10 11v6M14 11v6' },
  ]),
  up: () => createSvgIcon([{ d: 'm18 15-6-6-6 6' }]),
  down: () => createSvgIcon([{ d: 'm6 9 6 6 6-6' }]),
  close: () => createSvgIcon([{ d: 'M18 6 6 18M6 6l12 12' }]),
  plus: () => createSvgIcon([{ d: 'M12 5v14M5 12h14' }]),
  playlist: () => createSvgIcon([
    { d: 'M12 12H3M16 6H3M12 18H3' },
    { d: 'm16 12 5 3-5 3v-6Z', fill: 'currentColor', stroke: 'none' },
  ]),
  video: () => createSvgIcon([
    { tag: 'rect', x: 2, y: 5, width: 20, height: 14, rx: 3 },
    { d: 'm10 9 5 3-5 3V9z', fill: 'currentColor', stroke: 'none' },
  ]),
  alert: () => createSvgIcon([
    { tag: 'circle', cx: 12, cy: 12, r: 10 },
    { d: 'M12 8v4M12 16h.01' },
  ]),
  searchOff: () => createSvgIcon([
    { tag: 'circle', cx: 11, cy: 11, r: 8 },
    { d: 'm21 21-4.3-4.3M8 11h6' },
  ]),
};

/**
 * Firebase 설정값이 아직 예시 문구인지 검사합니다.
 */
function isFirebaseConfigured(config) {
  if (!config || typeof config !== 'object') return false;
  const required = ['apiKey', 'authDomain', 'projectId', 'appId'];
  return required.every((key) => {
    const val = String(config[key] || '').trim();
    return val.length > 0 && !val.startsWith('YOUR_');
  });
}

/**
 * 유튜브 각종 링크 형식(watch?v=, youtu.be/, shorts/, embed/, live/ 또는 11자리 ID)에서
 * 영상 ID 11자리를 안전하게 추출합니다.
 */
function extractYoutubeId(rawInput) {
  const input = String(rawInput || '').trim();
  if (!input) return null;

  // 11자리 ID만 직접 붙여 넣은 경우
  if (/^[A-Za-z0-9_-]{11}$/.test(input)) {
    return input;
  }

  // 프로토콜이 빠진 주소(예: youtu.be/...) 보정
  const normalized = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  let candidate = '';
  if (host === 'youtu.be') {
    candidate = parsed.pathname.split('/').filter(Boolean)[0] || '';
  } else {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (parsed.searchParams.has('v')) {
      candidate = parsed.searchParams.get('v') || '';
    } else if (segments.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(segments[0])) {
      candidate = segments[1];
    }
  }

  return /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
}

/**
 * 유튜브 썸네일 깨짐 방지 로더 (필수 사양)
 * - 기본으로 maxresdefault.jpg 사용
 * - 유튜브가 404 대신 120×90 회색 빈 이미지를 반환할 때(naturalWidth === 120)
 *   또는 로드 오류가 발생할 때 hqdefault.jpg로 자동 대체
 * - hqdefault.jpg까지 실패하면 깔끔한 SVG 플레이스홀더로 표시
 */
function attachThumbnailFallback(img, youtubeId, container) {
  const cleanId = extractYoutubeId(youtubeId);
  if (!cleanId) {
    showThumbPlaceholder(container);
    return;
  }

  img.dataset.fallbackStep = 'maxres';
  img.addEventListener('load', () => {
    // 120×90 회색 빈 썸네일 감지 시 hqdefault로 교체
    if (img.naturalWidth === 120 && img.dataset.fallbackStep === 'maxres') {
      img.dataset.fallbackStep = 'hq';
      img.src = `https://i.ytimg.com/vi/${cleanId}/hqdefault.jpg`;
    }
  });
  img.addEventListener('error', () => {
    if (img.dataset.fallbackStep === 'maxres') {
      img.dataset.fallbackStep = 'hq';
      img.src = `https://i.ytimg.com/vi/${cleanId}/hqdefault.jpg`;
    } else if (container) {
      showThumbPlaceholder(container);
    }
  });
  img.src = `https://i.ytimg.com/vi/${cleanId}/maxresdefault.jpg`;
}

function showThumbPlaceholder(container) {
  if (!container) return;
  container.replaceChildren();
  const box = document.createElement('div');
  box.className = 'thumb-fallback';
  box.appendChild(ICONS.video());
  container.appendChild(box);
}

/* --------------------------------------------------------------------------
   미리보기 예시 데이터 (Firebase 연결 설정 전 레이아웃·로딩 확인 전용)
   - 실제 firebaseConfig를 입력하면 자동으로 비활성화되며 Firestore 데이터만 사용합니다.
   -------------------------------------------------------------------------- */
function createMockThumbDataUri({ label, sub, bg1, bg2, accent, bar }) {
  const safe = (str) => String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
    </defs>
    <rect width="640" height="360" fill="url(#g)"/>
    <circle cx="545" cy="70" r="140" fill="${accent}" opacity="0.16"/>
    <circle cx="110" cy="310" r="120" fill="${bar}" opacity="0.14"/>
    <path d="M28 52V28h24M612 52V28h-24M28 308v24h24M612 308v24h-24" fill="none" stroke="#ffffff" stroke-opacity="0.28" stroke-width="2.5" stroke-linecap="round"/>
    <rect x="48" y="138" width="56" height="5" rx="2.5" fill="${bar}"/>
    <text x="48" y="200" fill="#ffffff" font-family="Noto Sans KR, sans-serif" font-size="44" font-weight="800" letter-spacing="-1">${safe(label)}</text>
    <text x="48" y="242" fill="#e5e7eb" font-family="Plus Jakarta Sans, Noto Sans KR, sans-serif" font-size="20" font-weight="600" opacity="0.88">${safe(sub)}</text>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function createMockArchiveData() {
  const categories = [
    { id: 'mock-cat-sports', name: '체육대회', order: 0 },
    { id: 'mock-cat-promo', name: '홍보영상', order: 1 },
    { id: 'mock-cat-festival', name: '한백제', order: 2 },
    { id: 'mock-cat-news', name: '교내 뉴스', order: 3 },
  ];

  const videos = [
    {
      id: 'mock-vid-1',
      isMock: true,
      youtubeId: '',
      title: '2026 한백제 개막 무대 풀버전',
      uploadDate: '2026-10-22',
      categoryIds: ['mock-cat-festival'],
      mockThumb: createMockThumbDataUri({ label: '2026 한백제', sub: 'OPENING STAGE · HBBS', bg1: '#0f172a', bg2: '#1e5091', accent: '#6ea9f0', bar: '#4ca850' }),
    },
    {
      id: 'mock-vid-2',
      isMock: true,
      youtubeId: '',
      title: '제11회 체육대회 이어달리기 결승 하이라이트',
      uploadDate: '2026-05-18',
      categoryIds: ['mock-cat-sports'],
      mockThumb: createMockThumbDataUri({ label: '체육대회', sub: 'FINAL RELAY · HBBS', bg1: '#111827', bg2: '#1f5a27', accent: '#6fcf72', bar: '#72adf2' }),
    },
    {
      id: 'mock-vid-3',
      isMock: true,
      youtubeId: '',
      title: '신입생 환영 한백고등학교 방송부 홍보영상',
      uploadDate: '2026-03-11',
      categoryIds: ['mock-cat-promo'],
      mockThumb: createMockThumbDataUri({ label: 'HBBS 2026', sub: 'CLUB PROMOTION', bg1: '#111113', bg2: '#27272a', accent: '#6ea9f0', bar: '#4ca850' }),
    },
    {
      id: 'mock-vid-4',
      isMock: true,
      youtubeId: '',
      title: '10월 교내 뉴스 — 축제 준비 현장 취재',
      uploadDate: '2026-10-08',
      categoryIds: ['mock-cat-news', 'mock-cat-festival'],
      mockThumb: createMockThumbDataUri({ label: 'HBBS NEWS', sub: 'OCTOBER EDITION', bg1: '#0c1f38', bg2: '#173f73', accent: '#72adf2', bar: '#6fcf72' }),
    },
    {
      id: 'mock-vid-5',
      isMock: true,
      youtubeId: '',
      title: '2026 한백제 동아리 합동 공연 스케치',
      uploadDate: '2026-10-24',
      categoryIds: ['mock-cat-festival'],
      mockThumb: createMockThumbDataUri({ label: '동아리 공연', sub: 'FESTIVAL SKETCH', bg1: '#121214', bg2: '#1e5091', accent: '#4ca850', bar: '#72adf2' }),
    },
    {
      id: 'mock-vid-6',
      isMock: true,
      youtubeId: '',
      title: '체육대회 응원전 베스트 장면 모음',
      uploadDate: '2026-05-19',
      categoryIds: ['mock-cat-sports', 'mock-cat-promo'],
      mockThumb: createMockThumbDataUri({ label: '응원전 BEST', sub: 'SPORTS DAY 2026', bg1: '#143319', bg2: '#2c7a33', accent: '#6fcf72', bar: '#ffffff' }),
    },
    {
      id: 'mock-vid-7',
      isMock: true,
      youtubeId: '',
      title: '2026학년도 1학기 학교생활 안내 영상',
      uploadDate: '2026-03-04',
      categoryIds: ['mock-cat-promo', 'mock-cat-news'],
      mockThumb: createMockThumbDataUri({ label: '학교생활 안내', sub: 'HANBAEK GUIDE', bg1: '#18181b', bg2: '#196875', accent: '#6ecad6', bar: '#4ca850' }),
    },
    {
      id: 'mock-vid-8',
      isMock: true,
      youtubeId: '',
      title: '2025 한백제 피날레 엔딩 크레딧',
      uploadDate: '2025-10-25',
      categoryIds: ['mock-cat-festival'],
      mockThumb: createMockThumbDataUri({ label: '2025 피날레', sub: 'ENDING CREDIT', bg1: '#0a0a0b', bg2: '#26262b', accent: '#72adf2', bar: '#6fcf72' }),
    },
  ];

  const playlists = [
    {
      id: 'mock-pl-1',
      isMock: true,
      title: '2026 한백제 모아보기',
      description: '개막 무대부터 동아리 공연, 축제 준비 뉴스까지 한 번에 이어서 볼 수 있어요.',
      videoIds: ['mock-vid-4', 'mock-vid-1', 'mock-vid-5'],
    },
    {
      id: 'mock-pl-2',
      isMock: true,
      title: '체육대회 하이라이트',
      description: '이어달리기 결승과 반별 응원전 명장면을 모아 두었어요.',
      videoIds: ['mock-vid-2', 'mock-vid-6'],
    },
  ];

  return { categories, videos, playlists };
}

function createThumbElement(youtubeIdOrVideo, altText, lazy = true) {
  const frame = document.createElement('div');
  frame.className = 'thumb-frame';
  const img = document.createElement('img');
  img.className = 'thumb-img';
  img.alt = altText || '영상 썸네일';
  img.decoding = 'async';
  if (lazy) img.loading = 'lazy';

  if (youtubeIdOrVideo && typeof youtubeIdOrVideo === 'object' && youtubeIdOrVideo.mockThumb) {
    img.src = youtubeIdOrVideo.mockThumb;
    frame.appendChild(img);
    return frame;
  }

  frame.appendChild(img);
  attachThumbnailFallback(img, youtubeIdOrVideo, frame);
  return frame;
}

/**
 * YYYY-MM-DD 날짜를 읽기 좋은 한국어 형식으로 변환합니다.
 */
function formatDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateStr;
  return `${match[1]}.${match[2]}.${match[3]}`;
}

/**
 * YYYY-MM-DD 형식이 실제 존재하는 달력 날짜인지 검사합니다.
 */
function isValidDateString(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/**
 * 오늘 날짜를 로컬 기준 YYYY-MM-DD 문자열로 반환합니다.
 */
function getTodayInputValue() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 카테고리 ID에 대응하는 색상 톤 인덱스(0~7)를 돌려줍니다.
 */
function getCategoryToneIndex(categoryId) {
  const idx = state.categories.findIndex((cat) => cat.id === categoryId);
  if (idx >= 0) return idx % CATEGORY_TONE_COUNT;
  return 0;
}

function getCategoryMap() {
  return new Map(state.categories.map((cat) => [cat.id, cat]));
}

function getVideoMap() {
  return new Map(state.videos.map((video) => [video.id, video]));
}

/**
 * 삭제된 카테고리 ID가 남아 있어도 에러 없이 유효한 카테고리 목록만 돌려줍니다.
 */
function getValidCategories(categoryIds) {
  if (!Array.isArray(categoryIds)) return [];
  const map = getCategoryMap();
  const result = [];
  const seen = new Set();
  categoryIds.forEach((id) => {
    if (seen.has(id)) return;
    const found = map.get(id);
    if (found) {
      seen.add(id);
      result.push(found);
    }
  });
  return result;
}

/**
 * 삭제된 영상 ID를 건너뛰고 플레이리스트의 실제 재생 가능 목록을 반환합니다.
 */
function getValidPlaylistVideos(playlist) {
  if (!playlist || !Array.isArray(playlist.videoIds)) return [];
  const map = getVideoMap();
  const list = [];
  playlist.videoIds.forEach((id) => {
    const found = map.get(id);
    if (found) list.push(found);
  });
  return list;
}

/**
 * 영상 날짜 기준 정렬 비교 (동일 날짜면 등록 시각 순으로 안정 정렬)
 */
function compareVideos(a, b, order = 'newest') {
  const dateA = a.uploadDate || '';
  const dateB = b.uploadDate || '';
  if (dateA !== dateB) {
    return order === 'newest' ? dateB.localeCompare(dateA) : dateA.localeCompare(dateB);
  }
  const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
  const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
  return order === 'newest' ? timeB - timeA : timeA - timeB;
}

/**
 * 화면 하단 토스트 알림을 잠깐 표시합니다.
 */
function showToast(message, type = 'normal') {
  const toast = document.createElement('div');
  toast.className = type === 'error' ? 'toast is-error' : 'toast';
  toast.textContent = message;
  el.toastContainer.appendChild(toast);

  window.setTimeout(() => {
    toast.classList.add('is-leaving');
    window.setTimeout(() => toast.remove(), 220);
  }, 3000);
}

/**
 * Firebase 인증·권한 오류 코드를 이해하기 쉬운 해요체 문구로 바꿉니다.
 */
function getFriendlyErrorMessage(error, fallbackMessage) {
  const code = error?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return '이메일 또는 비밀번호가 맞지 않아요. 다시 확인해 주세요.';
    case 'auth/invalid-email':
      return '이메일 형식을 다시 확인해 주세요.';
    case 'auth/user-disabled':
      return '사용이 중지된 계정이에요. 관리자에게 문의해 주세요.';
    case 'auth/too-many-requests':
      return '로그인 시도가 너무 많았어요. 잠시 후 다시 시도해 주세요.';
    case 'auth/network-request-failed':
      return '네트워크 연결이 불안정해요. 연결 상태를 확인한 뒤 다시 시도해 주세요.';
    case 'permission-denied':
      return '이 계정에는 수정 권한이 없어요. 방송부 공용 관리자 계정으로 로그인해 주세요.';
    default:
      return fallbackMessage;
  }
}

function setInlineError(targetEl, message) {
  if (!message) {
    targetEl.textContent = '';
    targetEl.hidden = true;
    return;
  }
  targetEl.textContent = message;
  targetEl.hidden = false;
}

/* --------------------------------------------------------------------------
   5. 테마 전환 (시스템 설정 기본 · 수동 전환 결과 저장)
   -------------------------------------------------------------------------- */
function getCurrentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme, persist = false) {
  document.documentElement.setAttribute('data-theme', theme);
  const nextLabel = theme === 'dark' ? '밝은 화면으로 전환' : '어두운 화면으로 전환';
  el.themeToggleBtn.setAttribute('aria-label', nextLabel);
  el.themeToggleBtn.setAttribute('title', nextLabel);
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // 저장 공간 접근이 제한된 브라우저 환경에서는 무시
    }
  }
}

function initTheme() {
  applyTheme(getCurrentTheme(), false);

  // 수동으로 선택하지 않았을 때만 시스템 테마 변경을 따라감
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemChange = (event) => {
      try {
        if (!localStorage.getItem(THEME_STORAGE_KEY)) {
          applyTheme(event.matches ? 'dark' : 'light', false);
        }
      } catch {
        applyTheme(event.matches ? 'dark' : 'light', false);
      }
    };
    if (mq.addEventListener) mq.addEventListener('change', handleSystemChange);
  }

  el.themeToggleBtn.addEventListener('click', () => {
    const next = getCurrentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
  });
}

/* --------------------------------------------------------------------------
   6. Firebase 초기화 & 데이터 불러오기
   -------------------------------------------------------------------------- */
function initPreviewMode() {
  state.firebaseReady = false;
  state.previewMode = true;
  el.configNotice.hidden = false;

  const sample = createMockArchiveData();
  state.categories = sample.categories;
  state.videos = sample.videos;
  state.playlists = sample.playlists;

  playSkeletonTransition(680);
}

function playSkeletonTransition(durationMs = 680) {
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) {
    state.loading = false;
    renderAll();
    return;
  }
  state.loading = true;
  renderAll();
  window.setTimeout(() => {
    state.loading = false;
    renderAll();
  }, durationMs);
}

async function loadFirebaseModules() {
  if (fb) return fb;
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}`;
  const [appMod, authMod, fsMod] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);
  fb = {
    initializeApp: appMod.initializeApp,
    getAuth: authMod.getAuth,
    onAuthStateChanged: authMod.onAuthStateChanged,
    signInWithEmailAndPassword: authMod.signInWithEmailAndPassword,
    signOut: authMod.signOut,
    getFirestore: fsMod.getFirestore,
    collection: fsMod.collection,
    doc: fsMod.doc,
    getDocs: fsMod.getDocs,
    addDoc: fsMod.addDoc,
    updateDoc: fsMod.updateDoc,
    deleteDoc: fsMod.deleteDoc,
    writeBatch: fsMod.writeBatch,
    arrayRemove: fsMod.arrayRemove,
    serverTimestamp: fsMod.serverTimestamp,
  };
  return fb;
}

async function initFirebase() {
  if (!isFirebaseConfigured(firebaseConfig)) {
    initPreviewMode();
    return;
  }

  state.loading = true;
  state.loadError = '';
  renderAll();

  try {
    const sdk = await loadFirebaseModules();
    const app = sdk.initializeApp(firebaseConfig);
    state.auth = sdk.getAuth(app);
    state.db = sdk.getFirestore(app);
    state.firebaseReady = true;
    state.previewMode = false;
    el.configNotice.hidden = true;

    // 로그인 상태 변화 감지
    sdk.onAuthStateChanged(state.auth, async (user) => {
      state.user = user || null;
      updateAuthUI();

      // 관리자가 로그인했을 때 카테고리 DB가 비어 있으면 기본값 자동 생성
      if (state.user && !state.defaultInitAttempted) {
        state.defaultInitAttempted = true;
        await initDefaultCategoriesIfEmpty();
      }
      if (!state.user) {
        state.defaultInitAttempted = false;
        if (state.activeView === 'admin') {
          switchView('videos');
        }
      }
      renderAll();
    });

    await loadArchiveData();
  } catch (error) {
    state.firebaseReady = false;
    state.previewMode = false;
    state.loading = false;
    state.loadError = '영상 저장소에 연결하지 못했어요. 인터넷 연결과 설정 값을 확인한 뒤 다시 시도해 주세요.';
    el.configNotice.hidden = false;
    renderAll();
  }
}

/**
 * 카테고리·영상·플레이리스트 전체를 불러옵니다.
 * silent가 true면 기존 화면을 유지한 채 조용히 최신 목록으로 갱신합니다.
 */
async function loadArchiveData({ silent = false } = {}) {
  if (!state.firebaseReady || !state.db) return;

  if (!silent) {
    state.loading = true;
    state.loadError = '';
    renderVideoView();
    renderPlaylistView();
  }

  try {
    const [catSnap, videoSnap, playlistSnap] = await Promise.all([
      fb.getDocs(fb.collection(state.db, 'categories')),
      fb.getDocs(fb.collection(state.db, 'videos')),
      fb.getDocs(fb.collection(state.db, 'playlists')),
    ]);

    state.categories = catSnap.docs
      .map((snap) => {
        const data = snap.data() || {};
        return {
          id: snap.id,
          name: String(data.name || '').trim(),
          order: Number.isFinite(data.order) ? data.order : 9999,
        };
      })
      .filter((cat) => cat.name.length > 0)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ko'));

    state.videos = videoSnap.docs
      .map((snap) => {
        const data = snap.data() || {};
        return {
          id: snap.id,
          youtubeId: String(data.youtubeId || '').trim(),
          title: String(data.title || '').trim(),
          uploadDate: String(data.uploadDate || '').trim(),
          categoryIds: Array.isArray(data.categoryIds) ? data.categoryIds : [],
          createdAt: data.createdAt || null,
        };
      })
      .filter((v) => v.youtubeId && v.title);

    state.playlists = playlistSnap.docs
      .map((snap) => {
        const data = snap.data() || {};
        return {
          id: snap.id,
          title: String(data.title || '').trim(),
          description: String(data.description || '').trim(),
          videoIds: Array.isArray(data.videoIds) ? data.videoIds : [],
          createdAt: data.createdAt || null,
        };
      })
      .filter((p) => p.title.length > 0)
      .sort((a, b) => {
        const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
        const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
        return timeB - timeA;
      });

    // 사라진 카테고리 필터 선택값 정리
    const validCatIds = new Set(state.categories.map((c) => c.id));
    for (const id of Array.from(state.selectedCategoryIds)) {
      if (!validCatIds.has(id)) state.selectedCategoryIds.delete(id);
    }
    for (const id of Array.from(state.videoFormCategoryIds)) {
      if (!validCatIds.has(id)) state.videoFormCategoryIds.delete(id);
    }
  } catch (error) {
    state.loadError = '아카이브 목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
  } finally {
    state.loading = false;
    renderAll();
  }
}

/**
 * categories 컬렉션이 완전히 비어 있을 때 기본 카테고리 3종을 자동 생성합니다.
 */
async function initDefaultCategoriesIfEmpty() {
  if (!state.firebaseReady || !state.db || !state.user) return;
  try {
    const snap = await fb.getDocs(fb.collection(state.db, 'categories'));
    if (!snap.empty) return;

    const batch = fb.writeBatch(state.db);
    DEFAULT_CATEGORIES.forEach((name, idx) => {
      const ref = fb.doc(fb.collection(state.db, 'categories'));
      batch.set(ref, { name, order: idx });
    });
    await batch.commit();
    await loadArchiveData({ silent: true });
    showToast('기본 카테고리(체육대회, 홍보영상, 한백제)를 준비했어요.');
  } catch (error) {
    // 권한이 없는 계정이거나 일시적 오류일 경우 안내만 표시
    if (error?.code === 'permission-denied') {
      showToast('이 계정에는 초기 카테고리를 만들 권한이 없어요.', 'error');
    }
  }
}

/* --------------------------------------------------------------------------
   7. 인증 UI & 뷰 전환
   -------------------------------------------------------------------------- */
function updateAuthUI() {
  const loggedIn = Boolean(state.user);
  el.openLoginBtn.hidden = loggedIn;
  el.adminHeaderControls.hidden = !loggedIn;
  el.mobileTabAdmin.hidden = !loggedIn;
  el.adminUserEmail.textContent = loggedIn ? `${state.user.email || ''} 계정으로 로그인했어요.` : '';
}

function switchView(viewName) {
  if (viewName === 'admin' && !state.user) {
    openLoginModal();
    return;
  }

  state.activeView = viewName;
  const isAdminView = viewName === 'admin';
  if (state.sortDropdownOpen) setSortDropdownOpen(false);
  if (state.datePickerOpen) setDatePickerOpen(false);

  // 상단 요약 카드와 일반 탭은 일반 보기 화면에서만 표시
  el.archiveOverview.hidden = isAdminView;
  el.mainTabsWrap.hidden = isAdminView;

  el.viewVideos.hidden = viewName !== 'videos';
  el.viewPlaylists.hidden = viewName !== 'playlists';
  el.viewAdmin.hidden = !isAdminView;

  el.tabVideos.classList.toggle('is-active', viewName === 'videos');
  el.tabVideos.setAttribute('aria-selected', String(viewName === 'videos'));

  el.tabPlaylists.classList.toggle('is-active', viewName === 'playlists');
  el.tabPlaylists.setAttribute('aria-selected', String(viewName === 'playlists'));

  // 모바일 하단 내비게이션 활성 상태 동기화
  el.mobileTabVideos.classList.toggle('is-active', viewName === 'videos');
  if (viewName === 'videos') el.mobileTabVideos.setAttribute('aria-current', 'page');
  else el.mobileTabVideos.removeAttribute('aria-current');

  el.mobileTabPlaylists.classList.toggle('is-active', viewName === 'playlists');
  if (viewName === 'playlists') el.mobileTabPlaylists.setAttribute('aria-current', 'page');
  else el.mobileTabPlaylists.removeAttribute('aria-current');

  el.mobileTabAdmin.classList.toggle('is-active', isAdminView);
  if (isAdminView) el.mobileTabAdmin.setAttribute('aria-current', 'page');
  else el.mobileTabAdmin.removeAttribute('aria-current');

  el.openAdminBtn.classList.toggle('btn-primary', isAdminView);
  el.openAdminBtn.classList.toggle('btn-tonal', !isAdminView);

  if (isAdminView) {
    renderAdminPanel();
  }
}

function switchAdminTab(tabName) {
  state.activeAdminTab = tabName;
  const map = {
    videos: [el.adminTabVideos, el.adminPanelVideos],
    categories: [el.adminTabCategories, el.adminPanelCategories],
    playlists: [el.adminTabPlaylists, el.adminPanelPlaylists],
  };
  Object.entries(map).forEach(([key, [tabBtn, panel]]) => {
    const active = key === tabName;
    tabBtn.classList.toggle('is-active', active);
    tabBtn.setAttribute('aria-selected', String(active));
    panel.hidden = !active;
  });
}

/* --------------------------------------------------------------------------
   8. 전체 렌더링 (요약 · 필터 · 영상 · 플레이리스트 · 관리자)
   -------------------------------------------------------------------------- */
function renderAll() {
  renderOverview();
  renderCategoryFilters();
  renderVideoView();
  renderPlaylistView();
  if (state.user && state.activeView === 'admin') {
    renderAdminPanel();
  }
}

/**
 * 상단 요약 카드와 실제 카테고리 분포 막대를 그립니다.
 */
function renderOverview() {
  el.statVideoCount.textContent = String(state.videos.length);
  el.statPlaylistCount.textContent = String(state.playlists.length);
  el.statCategoryCount.textContent = String(state.categories.length);

  // 카테고리별 연결 영상 수 집계 (삭제된 카테고리 ID는 자동 무시)
  const counts = new Map();
  state.categories.forEach((cat) => counts.set(cat.id, 0));
  state.videos.forEach((video) => {
    getValidCategories(video.categoryIds).forEach((cat) => {
      counts.set(cat.id, (counts.get(cat.id) || 0) + 1);
    });
  });

  const nonZero = state.categories
    .map((cat, idx) => ({ cat, idx, count: counts.get(cat.id) || 0 }))
    .filter((entry) => entry.count > 0);
  const totalTagged = nonZero.reduce((sum, item) => sum + item.count, 0);

  if (totalTagged === 0) {
    el.categoryBreakdown.hidden = true;
    return;
  }

  el.categoryBreakdown.hidden = false;
  el.breakdownBar.replaceChildren();
  el.breakdownLegend.replaceChildren();

  nonZero.forEach(({ cat, idx, count }) => {
    const toneClass = `cat-tone-${idx % CATEGORY_TONE_COUNT}`;
    const pct = (count / totalTagged) * 100;

    const seg = document.createElement('span');
    seg.className = `breakdown-segment ${toneClass}`;
    seg.style.width = `${pct.toFixed(2)}%`;
    seg.title = `${cat.name} ${count}편`;
    el.breakdownBar.appendChild(seg);

    const legendBtn = document.createElement('button');
    legendBtn.type = 'button';
    legendBtn.className = `legend-chip ${toneClass}`;
    legendBtn.setAttribute('aria-label', `${cat.name} 카테고리로 영상 보기 (${count}편)`);
    const dot = document.createElement('span');
    dot.className = 'cat-dot';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = cat.name;
    const countSpan = document.createElement('span');
    countSpan.className = 'legend-chip-count';
    countSpan.textContent = `${count}`;
    legendBtn.append(dot, nameSpan, countSpan);
    legendBtn.addEventListener('click', () => {
      state.selectedCategoryIds.clear();
      state.selectedCategoryIds.add(cat.id);
      switchView('videos');
      renderCategoryFilters();
      renderVideoView();
    });
    el.breakdownLegend.appendChild(legendBtn);
  });
}

/**
 * 상단 다중 선택 카테고리 필터 칩을 동적으로 그립니다.
 */
function renderCategoryFilters() {
  el.categoryFilterList.replaceChildren();

  const allChip = document.createElement('button');
  allChip.type = 'button';
  const allSelected = state.selectedCategoryIds.size === 0;
  allChip.className = `filter-chip filter-chip-all${allSelected ? ' is-selected' : ''}`;
  allChip.setAttribute('aria-pressed', String(allSelected));
  allChip.appendChild(ICONS.check());
  const allLabel = document.createElement('span');
  allLabel.textContent = '전체';
  allChip.appendChild(allLabel);
  allChip.addEventListener('click', () => {
    if (state.selectedCategoryIds.size === 0) return;
    state.selectedCategoryIds.clear();
    renderCategoryFilters();
    renderVideoView();
  });
  el.categoryFilterList.appendChild(allChip);

  state.categories.forEach((cat, idx) => {
    const selected = state.selectedCategoryIds.has(cat.id);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `filter-chip cat-tone-${idx % CATEGORY_TONE_COUNT}${selected ? ' is-selected' : ''}`;
    chip.setAttribute('aria-pressed', String(selected));

    const dot = document.createElement('span');
    dot.className = 'cat-dot';
    dot.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.textContent = cat.name;

    chip.append(dot, ICONS.check(), text);
    chip.addEventListener('click', () => {
      if (state.selectedCategoryIds.has(cat.id)) {
        state.selectedCategoryIds.delete(cat.id);
      } else {
        state.selectedCategoryIds.add(cat.id);
      }
      renderCategoryFilters();
      renderVideoView();
    });
    el.categoryFilterList.appendChild(chip);
  });
}

function createSkeletonCards(count = 8, type = 'video') {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i += 1) {
    const card = document.createElement('div');
    card.className = type === 'playlist' ? 'skeleton-card skeleton-card-playlist' : 'skeleton-card';
    card.setAttribute('aria-hidden', 'true');

    const thumb = document.createElement('div');
    thumb.className = 'skeleton-thumb shimmer';

    const body = document.createElement('div');
    body.className = 'skeleton-body';

    const l1 = document.createElement('div');
    l1.className = 'skeleton-line w-85 shimmer';

    const l2 = document.createElement('div');
    l2.className = 'skeleton-line w-55 shimmer';

    const chips = document.createElement('div');
    chips.className = 'skeleton-chip-row';
    const c1 = document.createElement('span');
    c1.className = 'skeleton-pill shimmer';
    const c2 = document.createElement('span');
    c2.className = 'skeleton-pill w-44 shimmer';
    chips.append(c1, c2);

    const l3 = document.createElement('div');
    l3.className = 'skeleton-line w-35 shimmer';

    body.append(l1, l2, chips, l3);
    card.append(thumb, body);
    frag.appendChild(card);
  }
  return frag;
}

function renderStateBox(box, options) {
  box.replaceChildren();
  box.hidden = false;

  const iconTile = document.createElement('div');
  iconTile.className = options.isError ? 'state-icon-tile is-error' : 'state-icon-tile';
  iconTile.appendChild(options.icon());

  const title = document.createElement('p');
  title.className = 'state-title';
  title.textContent = options.title;

  const desc = document.createElement('p');
  desc.className = 'state-desc';
  desc.textContent = options.desc;

  box.append(iconTile, title, desc);

  if (options.actionLabel && typeof options.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-pill';
    btn.textContent = options.actionLabel;
    btn.addEventListener('click', options.onAction);
    box.appendChild(btn);
  }
}

function renderCategoryChipsRow(container, categoryIds) {
  container.replaceChildren();
  const cats = getValidCategories(categoryIds);
  cats.forEach((cat) => {
    const badge = document.createElement('span');
    badge.className = `cat-badge cat-tone-${getCategoryToneIndex(cat.id)}`;
    badge.textContent = cat.name;
    container.appendChild(badge);
  });
}

function getFilteredVideos() {
  const query = state.searchQuery.trim().toLowerCase();
  const hasCatFilter = state.selectedCategoryIds.size > 0;
  const requiredCatIds = hasCatFilter ? Array.from(state.selectedCategoryIds) : [];

  return state.videos
    .filter((video) => {
      if (query && !video.title.toLowerCase().includes(query)) return false;
      if (hasCatFilter) {
        // 선택한 카테고리를 모두 포함한 영상만 표시 (AND 조건)
        const videoCatSet = new Set(video.categoryIds);
        const matchedAll = requiredCatIds.every((id) => videoCatSet.has(id));
        if (!matchedAll) return false;
      }
      return true;
    })
    .sort((a, b) => compareVideos(a, b, state.sortOrder));
}

/**
 * [전체 영상] 뷰를 렌더링합니다.
 * 카드에는 고화질 썸네일, 제목, 카테고리 칩, 업로드 날짜만 깔끔하게 표시합니다.
 */
function renderVideoView() {
  const hasActiveFilters = state.searchQuery.trim().length > 0 || state.selectedCategoryIds.size > 0;
  el.resetFiltersBtn.hidden = !hasActiveFilters;
  el.clearSearchBtn.hidden = state.searchQuery.length === 0;

  if (state.loading) {
    el.videoResultsCount.textContent = '영상을 불러오는 중이에요.';
    el.videoStateBox.hidden = true;
    el.videoGrid.replaceChildren(createSkeletonCards(8));
    return;
  }

  if (!state.firebaseReady && !state.previewMode) {
    el.videoResultsCount.textContent = '';
    el.videoGrid.replaceChildren();
    el.videoStateBox.hidden = true;
    return;
  }

  if (state.loadError) {
    el.videoResultsCount.textContent = '불러오기 실패';
    el.videoGrid.replaceChildren();
    renderStateBox(el.videoStateBox, {
      icon: ICONS.alert,
      isError: true,
      title: '영상 목록을 불러오지 못했어요',
      desc: state.loadError,
      actionLabel: '다시 시도',
      onAction: () => loadArchiveData(),
    });
    return;
  }

  const filtered = getFilteredVideos();
  const multiCatActive = state.selectedCategoryIds.size >= 2;
  const baseLabel = hasActiveFilters
    ? (multiCatActive ? `모두 포함한 영상 ${filtered.length}편` : `검색 결과 ${filtered.length}편`)
    : `전체 영상 ${filtered.length}편`;
  el.videoResultsCount.textContent = state.previewMode ? `${baseLabel} (미리보기 예시)` : baseLabel;

  el.videoGrid.replaceChildren();

  if (state.videos.length === 0) {
    renderStateBox(el.videoStateBox, {
      icon: ICONS.video,
      title: '등록된 영상이 아직 없어요',
      desc: state.user
        ? '관리자 패널에서 첫 번째 방송부 영상을 등록해 보세요.'
        : '방송부에서 영상을 올리면 이곳에서 바로 시청할 수 있어요.',
      actionLabel: state.user ? '영상 등록하기' : '',
      onAction: state.user ? () => {
        switchView('admin');
        switchAdminTab('videos');
        el.videoUrlInput.focus();
      } : null,
    });
    return;
  }

  if (filtered.length === 0) {
    const multiCatActive = state.selectedCategoryIds.size >= 2;
    renderStateBox(el.videoStateBox, {
      icon: ICONS.searchOff,
      title: multiCatActive ? '선택한 카테고리를 모두 포함한 영상이 없어요' : '조건에 맞는 영상이 없어요',
      desc: multiCatActive ? '다른 조합으로 고르거나 필터를 초기화해 보세요.' : '다른 검색어나 카테고리로 다시 찾아보세요.',
      actionLabel: '필터 초기화',
      onAction: resetFilters,
    });
    return;
  }

  el.videoStateBox.hidden = true;
  const frag = document.createDocumentFragment();

  filtered.forEach((video, idx) => {
    const card = document.createElement('article');
    card.className = 'video-card card-reveal';
    card.style.animationDelay = `${Math.min(idx, 7) * 42}ms`;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'video-card-trigger';
    trigger.setAttribute('aria-label', `${video.title} 재생`);

    const thumb = createThumbElement(video.isMock ? video : video.youtubeId, video.title, true);
    if (video.isMock) {
      const tag = document.createElement('span');
      tag.className = 'preview-tag';
      tag.textContent = '예시';
      thumb.appendChild(tag);
    }
    const playOverlay = document.createElement('div');
    playOverlay.className = 'play-overlay';
    const playBadge = document.createElement('span');
    playBadge.className = 'play-badge';
    playBadge.appendChild(ICONS.playFill());
    playOverlay.appendChild(playBadge);
    thumb.appendChild(playOverlay);

    const body = document.createElement('div');
    body.className = 'card-body';

    const title = document.createElement('h3');
    title.className = 'card-title';
    title.textContent = video.title;

    const metaBottom = document.createElement('div');
    metaBottom.className = 'card-meta-bottom';

    const validCats = getValidCategories(video.categoryIds);
    if (validCats.length > 0) {
      const chips = document.createElement('div');
      chips.className = 'card-chips';
      renderCategoryChipsRow(chips, video.categoryIds);
      metaBottom.appendChild(chips);
    }

    const dateEl = document.createElement('time');
    dateEl.className = 'meta-date';
    dateEl.dateTime = video.uploadDate;
    dateEl.textContent = formatDate(video.uploadDate);
    metaBottom.appendChild(dateEl);

    body.append(title, metaBottom);
    trigger.append(thumb, body);
    trigger.addEventListener('click', () => openVideoPlayer(video.id, trigger));
    card.appendChild(trigger);

    // 관리자 로그인 상태에서만 카드 하단 편집/삭제 버튼 표시
    if (state.user) {
      const adminBar = document.createElement('div');
      adminBar.className = 'card-admin-bar';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-ghost-sm';
      editBtn.append(ICONS.edit(), document.createTextNode('수정'));
      editBtn.setAttribute('aria-label', `${video.title} 수정`);
      editBtn.addEventListener('click', () => startEditVideo(video));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-ghost-sm is-danger';
      delBtn.append(ICONS.trash(), document.createTextNode('삭제'));
      delBtn.setAttribute('aria-label', `${video.title} 삭제`);
      delBtn.addEventListener('click', () => confirmDeleteVideo(video));

      adminBar.append(editBtn, delBtn);
      card.appendChild(adminBar);
    }

    frag.appendChild(card);
  });

  el.videoGrid.appendChild(frag);
}

/**
 * [플레이리스트] 뷰를 렌더링합니다.
 */
function renderPlaylistView() {
  if (state.loading) {
    el.playlistResultsCount.textContent = '플레이리스트를 불러오는 중이에요.';
    el.playlistStateBox.hidden = true;
    el.playlistGrid.replaceChildren(createSkeletonCards(4, 'playlist'));
    return;
  }

  if (!state.firebaseReady && !state.previewMode) {
    el.playlistResultsCount.textContent = '';
    el.playlistGrid.replaceChildren();
    el.playlistStateBox.hidden = true;
    return;
  }

  if (state.loadError) {
    el.playlistResultsCount.textContent = '불러오기 실패';
    el.playlistGrid.replaceChildren();
    renderStateBox(el.playlistStateBox, {
      icon: ICONS.alert,
      isError: true,
      title: '플레이리스트를 불러오지 못했어요',
      desc: state.loadError,
      actionLabel: '다시 시도',
      onAction: () => loadArchiveData(),
    });
    return;
  }

  el.playlistResultsCount.textContent = state.previewMode
    ? `플레이리스트 ${state.playlists.length}개 (미리보기 예시)`
    : `플레이리스트 ${state.playlists.length}개`;
  el.playlistGrid.replaceChildren();

  if (state.playlists.length === 0) {
    renderStateBox(el.playlistStateBox, {
      icon: ICONS.playlist,
      title: '만들어진 플레이리스트가 아직 없어요',
      desc: state.user
        ? '관리자 패널에서 행사별·주제별 모아보기를 만들어 보세요.'
        : '방송부에서 모아보기를 구성하면 이곳에 나타나요.',
      actionLabel: state.user ? '플레이리스트 만들기' : '',
      onAction: state.user ? () => {
        switchView('admin');
        switchAdminTab('playlists');
        el.playlistTitleInput.focus();
      } : null,
    });
    return;
  }

  el.playlistStateBox.hidden = true;
  const frag = document.createDocumentFragment();

  state.playlists.forEach((playlist, idx) => {
    const validVideos = getValidPlaylistVideos(playlist);
    const firstVideo = validVideos[0] || null;

    const card = document.createElement('article');
    card.className = 'playlist-card card-reveal';
    card.style.animationDelay = `${Math.min(idx, 5) * 55}ms`;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'playlist-card-trigger';
    trigger.setAttribute('aria-label', `${playlist.title} 플레이리스트 재생 (${validVideos.length}편)`);

    const thumb = firstVideo
      ? createThumbElement(firstVideo.isMock ? firstVideo : firstVideo.youtubeId, playlist.title, true)
      : (() => {
        const emptyFrame = document.createElement('div');
        emptyFrame.className = 'thumb-frame';
        showThumbPlaceholder(emptyFrame);
        return emptyFrame;
      })();

    const countPill = document.createElement('span');
    countPill.className = 'playlist-count-pill';
    countPill.append(ICONS.playlist(), document.createTextNode(`${validVideos.length}편`));
    thumb.appendChild(countPill);

    const playOverlay = document.createElement('div');
    playOverlay.className = 'play-overlay';
    const playBadge = document.createElement('span');
    playBadge.className = 'play-badge';
    playBadge.appendChild(ICONS.playFill());
    playOverlay.appendChild(playBadge);
    thumb.appendChild(playOverlay);

    const body = document.createElement('div');
    body.className = 'card-body';

    const title = document.createElement('h3');
    title.className = 'card-title';
    title.textContent = playlist.title;
    body.appendChild(title);

    if (playlist.description) {
      const desc = document.createElement('p');
      desc.className = 'playlist-desc';
      desc.textContent = playlist.description;
      body.appendChild(desc);
    }

    const cue = document.createElement('span');
    cue.className = 'playlist-footer-cue';
    cue.append(ICONS.playFill(), document.createTextNode(validVideos.length > 0 ? '모아보기 재생' : '수록 영상 없음'));
    body.appendChild(cue);

    trigger.append(thumb, body);
    trigger.addEventListener('click', () => openPlaylistPlayer(playlist.id, null, trigger));
    card.appendChild(trigger);

    if (state.user) {
      const adminBar = document.createElement('div');
      adminBar.className = 'card-admin-bar';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-ghost-sm';
      editBtn.append(ICONS.edit(), document.createTextNode('수정'));
      editBtn.setAttribute('aria-label', `${playlist.title} 수정`);
      editBtn.addEventListener('click', () => startEditPlaylist(playlist));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-ghost-sm is-danger';
      delBtn.append(ICONS.trash(), document.createTextNode('삭제'));
      delBtn.setAttribute('aria-label', `${playlist.title} 삭제`);
      delBtn.addEventListener('click', () => confirmDeletePlaylist(playlist));

      adminBar.append(editBtn, delBtn);
      card.appendChild(adminBar);
    }

    frag.appendChild(card);
  });

  el.playlistGrid.appendChild(frag);
}

function resetFilters() {
  state.searchQuery = '';
  state.selectedCategoryIds.clear();
  el.videoSearchInput.value = '';
  renderCategoryFilters();
  renderVideoView();
}

/* --------------------------------------------------------------------------
   9. 유튜브 스타일 재생 모달
   -------------------------------------------------------------------------- */
function openVideoPlayer(videoId, opener = null) {
  const video = getVideoMap().get(videoId);
  if (!video) return;

  if (opener) state.lastFocusedElement = opener;
  state.player.open = true;
  state.player.mode = 'videos';
  state.player.playlistId = null;
  state.player.currentVideoId = video.id;

  // 같은 카테고리를 하나 이상 공유하는 다른 영상 목록 구성
  const myCats = new Set(getValidCategories(video.categoryIds).map((c) => c.id));
  const related = myCats.size === 0
    ? []
    : state.videos
      .filter((item) => item.id !== video.id && item.categoryIds.some((id) => myCats.has(id)))
      .sort((a, b) => compareVideos(a, b, 'newest'));

  state.player.queue = related;
  renderPlayerModal(video);
  if (el.playerModal.hidden) {
    showModal(el.playerModal, el.playerCloseBtn);
  }
}

function openPlaylistPlayer(playlistId, startVideoId = null, opener = null) {
  const playlist = state.playlists.find((p) => p.id === playlistId);
  if (!playlist) return;

  const queue = getValidPlaylistVideos(playlist);
  if (queue.length === 0) {
    showToast('이 플레이리스트에는 재생할 영상이 아직 없어요.');
    return;
  }

  const targetVideo = (startVideoId && queue.find((v) => v.id === startVideoId)) || queue[0];
  if (opener) state.lastFocusedElement = opener;

  state.player.open = true;
  state.player.mode = 'playlist';
  state.player.playlistId = playlist.id;
  state.player.currentVideoId = targetVideo.id;
  state.player.queue = queue;

  renderPlayerModal(targetVideo, playlist);
  showModal(el.playerModal, el.playerCloseBtn);
}

function renderPlayerModal(video, playlist = null) {
  const isPlaylistMode = state.player.mode === 'playlist' && playlist;
  const cleanId = extractYoutubeId(video.youtubeId);

  el.playerContextBadge.textContent = isPlaylistMode ? `플레이리스트 · ${playlist.title}` : '전체 영상';
  el.playerModalTitle.textContent = video.title;
  renderCategoryChipsRow(el.playerCategories, video.categoryIds);
  el.playerDate.dateTime = video.uploadDate;
  el.playerDate.textContent = formatDate(video.uploadDate);

  if (isPlaylistMode && playlist.description) {
    el.playerPlaylistDesc.textContent = playlist.description;
    el.playerPlaylistDesc.hidden = false;
  } else {
    el.playerPlaylistDesc.textContent = '';
    el.playerPlaylistDesc.hidden = true;
  }

  // 유튜브 임베드 또는 미리보기 슬레이트 표시
  if (video.isMock) {
    el.playerIframe.src = 'about:blank';
    el.playerIframe.hidden = true;
    el.playerMockSlate.hidden = false;
    el.playerMockImg.src = video.mockThumb || '';
    el.playerMockImg.alt = video.title;
    el.playerYoutubeLink.hidden = true;
  } else if (cleanId) {
    el.playerMockSlate.hidden = true;
    el.playerIframe.hidden = false;
    el.playerIframe.src = `https://www.youtube.com/embed/${cleanId}?rel=0`;
    el.playerIframe.title = `${video.title} 유튜브 플레이어`;
    el.playerYoutubeLink.href = `https://www.youtube.com/watch?v=${cleanId}`;
    el.playerYoutubeLink.hidden = false;
  } else {
    el.playerMockSlate.hidden = true;
    el.playerIframe.hidden = false;
    el.playerIframe.src = 'about:blank';
    el.playerYoutubeLink.href = 'https://www.youtube.com/';
    el.playerYoutubeLink.hidden = false;
  }

  // 사이드 목록 및 이전/다음 제어
  el.playerSideList.replaceChildren();

  if (isPlaylistMode) {
    const queue = state.player.queue;
    const currentIndex = queue.findIndex((item) => item.id === video.id);

    el.playerSideTitle.textContent = playlist.title;
    el.playerSideCount.textContent = `${currentIndex + 1} / ${queue.length}`;
    el.playerNavControls.hidden = queue.length <= 1;
    el.playerPrevBtn.disabled = currentIndex <= 0;
    el.playerNextBtn.disabled = currentIndex >= queue.length - 1;

    queue.forEach((item, index) => {
      const isCurrent = item.id === video.id;
      const btn = createSideQueueItem(item, index + 1, isCurrent, () => {
        if (isCurrent) return;
        state.player.currentVideoId = item.id;
        renderPlayerModal(item, playlist);
      });
      el.playerSideList.appendChild(btn);
    });
  } else {
    const related = state.player.queue;
    el.playerSideTitle.textContent = '같은 카테고리의 영상';
    el.playerSideCount.textContent = String(related.length);
    el.playerNavControls.hidden = true;

    if (related.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'side-empty';
      empty.textContent = '같은 카테고리에 다른 영상이 아직 없어요.';
      el.playerSideList.appendChild(empty);
    } else {
      related.forEach((item) => {
        const btn = createSideQueueItem(item, null, false, () => {
          openVideoPlayer(item.id);
        });
        el.playerSideList.appendChild(btn);
      });
    }
  }
}

function createSideQueueItem(video, orderNumber, isCurrent, onSelect) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `side-item${isCurrent ? ' is-current' : ''}`;
  if (isCurrent) btn.setAttribute('aria-current', 'true');

  if (orderNumber !== null) {
    const order = document.createElement('span');
    order.className = 'side-order';
    order.textContent = isCurrent ? '▶' : String(orderNumber);
    btn.appendChild(order);
  }

  const thumb = createThumbElement(video.isMock ? video : video.youtubeId, video.title, false);
  thumb.className = 'side-thumb';

  const info = document.createElement('div');
  info.className = 'side-info';
  const title = document.createElement('p');
  title.className = 'side-title';
  title.textContent = video.title;
  const meta = document.createElement('span');
  meta.className = 'side-meta';
  meta.textContent = isCurrent ? '재생 중' : formatDate(video.uploadDate);
  info.append(title, meta);

  btn.append(thumb, info);
  btn.addEventListener('click', onSelect);
  return btn;
}

function closePlayerModal() {
  state.player.open = false;
  // 모달을 닫을 때 영상 소리까지 완전히 정지
  el.playerIframe.src = 'about:blank';
  hideModal(el.playerModal);
}

/* --------------------------------------------------------------------------
   10. 모달 공통 열기/닫기 및 포커스 가둠(접근성)
   -------------------------------------------------------------------------- */
function getActiveModal() {
  if (!el.confirmModal.hidden) return el.confirmModal;
  if (!el.loginModal.hidden) return el.loginModal;
  if (!el.playerModal.hidden) return el.playerModal;
  return null;
}

function showModal(modalEl, focusTarget) {
  modalEl.hidden = false;
  document.body.classList.add('modal-open');
  if (focusTarget) {
    window.requestAnimationFrame(() => focusTarget.focus());
  }
}

function hideModal(modalEl) {
  modalEl.hidden = true;
  if (!getActiveModal()) {
    document.body.classList.remove('modal-open');
    if (state.lastFocusedElement && typeof state.lastFocusedElement.focus === 'function') {
      state.lastFocusedElement.focus();
      state.lastFocusedElement = null;
    }
  }
}

function openLoginModal() {
  state.lastFocusedElement = document.activeElement;
  setInlineError(el.loginError, '');
  if (!state.firebaseReady) {
    setInlineError(el.loginError, '아직 영상 저장소 연결 설정이 끝나지 않았어요.');
  }
  showModal(el.loginModal, el.loginEmailInput);
}

function closeLoginModal() {
  el.loginPasswordInput.value = '';
  el.loginPasswordInput.type = 'password';
  el.togglePasswordBtn.classList.remove('is-showing');
  el.togglePasswordBtn.setAttribute('aria-label', '비밀번호 보기');
  setInlineError(el.loginError, '');
  hideModal(el.loginModal);
}

function askConfirmation({ title, desc, okLabel = '삭제' }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    if (!getActiveModal()) state.lastFocusedElement = prevFocus;
    el.confirmModalTitle.textContent = title;
    el.confirmModalDesc.textContent = desc;
    el.confirmOkBtn.textContent = okLabel;
    state.confirmResolver = resolve;
    showModal(el.confirmModal, el.confirmCancelBtn);
  });
}

function finishConfirmation(accepted) {
  const resolver = state.confirmResolver;
  state.confirmResolver = null;
  hideModal(el.confirmModal);
  if (resolver) resolver(accepted);
}

/* --------------------------------------------------------------------------
   11. 관리자 패널 렌더링 및 CRUD 기능
   -------------------------------------------------------------------------- */
function renderAdminPanel() {
  if (!state.user) return;
  renderAdminVideoCategories();
  renderAdminVideoList();
  renderAdminCategoryList();
  renderPlaylistEditorLists();
  renderAdminPlaylistList();
  switchAdminTab(state.activeAdminTab);
}

/* ----- 11-1. 영상 관리 ----- */
function renderAdminVideoCategories() {
  el.videoFormCategories.replaceChildren();
  el.videoFormCatEmpty.hidden = state.categories.length > 0;

  state.categories.forEach((cat, idx) => {
    const selected = state.videoFormCategoryIds.has(cat.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-chip cat-tone-${idx % CATEGORY_TONE_COUNT}${selected ? ' is-selected' : ''}`;
    btn.setAttribute('aria-pressed', String(selected));

    const dot = document.createElement('span');
    dot.className = 'cat-dot';
    dot.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.textContent = cat.name;

    btn.append(dot, ICONS.check(), label);
    btn.addEventListener('click', () => {
      if (state.videoFormCategoryIds.has(cat.id)) {
        state.videoFormCategoryIds.delete(cat.id);
      } else {
        state.videoFormCategoryIds.add(cat.id);
      }
      renderAdminVideoCategories();
    });
    el.videoFormCategories.appendChild(btn);
  });
}

/**
 * 제목에서 4자리 연도(예: 2025, 2026년, 2024학년도)를 안전하게 찾습니다.
 */
function extractYearFromTitle(title) {
  if (!title) return null;
  const match = String(title).match(/(?:^|[^\d])((?:19|20)\d{2})(?:년|학년도|[^\d]|$)/);
  return match ? match[1] : null;
}

/**
 * ISO 업로드 시각(publishedAt)을 로컬 기준 YYYY-MM-DD 문자열로 변환합니다.
 */
function parsePublishedDateToLocal(isoStr) {
  if (!isoStr) return '';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function setVideoFetchStatus(message, tone = '') {
  if (!message) {
    el.videoFetchStatus.textContent = '';
    el.videoFetchStatus.className = 'preview-status';
    el.videoFetchStatus.hidden = true;
    return;
  }
  el.videoFetchStatus.textContent = message;
  el.videoFetchStatus.className = tone ? `preview-status is-${tone}` : 'preview-status';
  el.videoFetchStatus.hidden = false;
}

function updateYearApplyButton(year) {
  state.detectedTitleYear = year || null;
  if (!year) {
    el.videoYearApplyBtn.hidden = true;
    el.videoYearApplyBtn.textContent = '';
    return;
  }
  el.videoYearApplyBtn.textContent = `${year}년(01-01)으로 입력`;
  el.videoYearApplyBtn.hidden = false;
}

function cancelPendingMetadataFetch() {
  if (state.metaFetchTimer) {
    window.clearTimeout(state.metaFetchTimer);
    state.metaFetchTimer = null;
  }
  if (state.metaFetchController) {
    state.metaFetchController.abort();
    state.metaFetchController = null;
  }
}

/**
 * 유튜브 링크에서 제목과 (YouTube Data API 키 설정 시) 업로드 날짜를 자동 입력합니다.
 */
async function fetchYoutubeMetadata(youtubeId, { force = false } = {}) {
  if (!youtubeId) return;
  if (!force && state.lastFetchedYoutubeId === youtubeId) return;

  cancelPendingMetadataFetch();
  const controller = new AbortController();
  state.metaFetchController = controller;
  state.lastFetchedYoutubeId = youtubeId;

  updateYearApplyButton(null);
  setVideoFetchStatus('영상 정보를 불러오는 중이에요...', 'loading');
  el.videoRefetchBtn.disabled = true;

  let fetchedTitle = '';
  let fetchedDate = '';

  try {
    // 1순위: YouTube Data API v3 키가 설정돼 있으면 제목 + 정확한 업로드 날짜 조회
    const apiKey = String(YOUTUBE_API_KEY || '').trim();
    if (apiKey) {
      try {
        const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(youtubeId)}&key=${encodeURIComponent(apiKey)}`;
        const apiRes = await fetch(apiUrl, { signal: controller.signal });
        if (apiRes.ok) {
          const data = await apiRes.json();
          const snippet = data?.items?.[0]?.snippet;
          if (snippet) {
            fetchedTitle = String(snippet.title || '').trim();
            fetchedDate = parsePublishedDateToLocal(snippet.publishedAt);
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        // Data API 호출 실패 시 아래 oEmbed로 자동 대체
      }
    }

    // 2순위: 공식 YouTube oEmbed (API 키 없이도 공개·일부공개 영상 제목 자동 조회)
    if (!fetchedTitle) {
      const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${youtubeId}`)}&format=json`;
      const res = await fetch(oembedUrl, { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        fetchedTitle = String(data?.title || '').trim();
      }
    }

    if (controller.signal.aborted) return;

    const currentTitle = el.videoTitleInput.value.trim();
    const canFillTitle = force || !currentTitle || currentTitle === state.lastAutoTitle;
    if (fetchedTitle && canFillTitle) {
      el.videoTitleInput.value = fetchedTitle;
      state.lastAutoTitle = fetchedTitle;
    }

    const currentDate = el.videoDateInput.value.trim();
    const todayStr = getTodayInputValue();
    const canFillDate = force || !currentDate || currentDate === todayStr || currentDate === state.lastAutoDate;
    if (fetchedDate && canFillDate) {
      el.videoDateInput.value = fetchedDate;
      state.lastAutoDate = fetchedDate;
    }

    if (fetchedTitle && fetchedDate) {
      updateYearApplyButton(null);
      setVideoFetchStatus('제목과 업로드 날짜를 자동으로 채웠어요.', 'ok');
    } else if (fetchedTitle) {
      const detectedYear = extractYearFromTitle(fetchedTitle);
      if (detectedYear && !fetchedDate) {
        updateYearApplyButton(detectedYear);
        setVideoFetchStatus('제목을 자동으로 채웠어요. 업로드 날짜는 직접 확인해 선택해 주세요.', 'ok');
      } else {
        updateYearApplyButton(null);
        setVideoFetchStatus('제목을 자동으로 채웠어요. 정확한 업로드 날짜는 직접 확인해 주세요.', 'ok');
      }
    } else {
      setVideoFetchStatus('영상 정보를 자동으로 불러오지 못했어요. 제목과 날짜를 직접 입력해 주세요.', 'warn');
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
    setVideoFetchStatus('영상 정보를 자동으로 불러오지 못했어요. 제목과 날짜를 직접 입력해 주세요.', 'warn');
  } finally {
    if (state.metaFetchController === controller) {
      state.metaFetchController = null;
    }
    el.videoRefetchBtn.disabled = false;
  }
}

function updateVideoLinkPreview({ autoFetch = true } = {}) {
  const id = extractYoutubeId(el.videoUrlInput.value);
  if (!id) {
    cancelPendingMetadataFetch();
    state.lastFetchedYoutubeId = '';
    setVideoFetchStatus('');
    updateYearApplyButton(null);
    el.videoUrlPreview.hidden = true;
    return;
  }
  el.videoUrlPreview.hidden = false;
  el.videoPreviewId.textContent = id;
  const freshImg = document.createElement('img');
  freshImg.alt = '영상 썸네일 미리보기';
  const wrap = el.videoUrlPreview.querySelector('.preview-thumb-wrap');
  wrap.replaceChildren(freshImg);
  attachThumbnailFallback(freshImg, id, wrap);

  if (autoFetch && id !== state.lastFetchedYoutubeId) {
    cancelPendingMetadataFetch();
    state.metaFetchTimer = window.setTimeout(() => {
      state.metaFetchTimer = null;
      fetchYoutubeMetadata(id, { force: false });
    }, 350);
  }
}

function resetVideoForm() {
  cancelPendingMetadataFetch();
  state.editingVideoId = null;
  state.lastFetchedYoutubeId = '';
  state.lastAutoTitle = '';
  state.lastAutoDate = '';
  state.videoFormCategoryIds.clear();
  el.videoFormTitle.textContent = '새 영상 등록';
  el.videoFormSubmitBtn.textContent = '영상 등록';
  el.videoFormCancelBtn.hidden = true;
  el.videoUrlInput.value = '';
  el.videoTitleInput.value = '';
  el.videoDateInput.value = getTodayInputValue();
  if (state.datePickerOpen) setDatePickerOpen(false);
  setVideoFetchStatus('');
  updateYearApplyButton(null);
  el.videoUrlPreview.hidden = true;
  setInlineError(el.videoFormError, '');
  renderAdminVideoCategories();
  renderAdminVideoList();
}

function startEditVideo(video) {
  switchView('admin');
  switchAdminTab('videos');
  cancelPendingMetadataFetch();

  state.editingVideoId = video.id;
  state.lastFetchedYoutubeId = video.youtubeId;
  state.lastAutoTitle = '';
  state.lastAutoDate = '';
  state.videoFormCategoryIds = new Set(getValidCategories(video.categoryIds).map((c) => c.id));
  el.videoFormTitle.textContent = '영상 정보 수정';
  el.videoFormSubmitBtn.textContent = '변경 사항 저장';
  el.videoFormCancelBtn.hidden = false;
  el.videoUrlInput.value = `https://www.youtube.com/watch?v=${video.youtubeId}`;
  el.videoTitleInput.value = video.title;
  el.videoDateInput.value = video.uploadDate || getTodayInputValue();
  setVideoFetchStatus('');
  updateYearApplyButton(null);
  setInlineError(el.videoFormError, '');
  updateVideoLinkPreview({ autoFetch: false });
  renderAdminVideoCategories();
  renderAdminVideoList();

  el.videoForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  window.setTimeout(() => el.videoTitleInput.focus(), 200);
}

function renderAdminVideoList() {
  const q = state.adminVideoSearch.trim().toLowerCase();
  const list = state.videos
    .filter((v) => !q || v.title.toLowerCase().includes(q))
    .sort((a, b) => compareVideos(a, b, 'newest'));

  el.adminVideoCount.textContent = String(list.length);
  el.adminVideoList.replaceChildren();

  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'manage-empty';
    empty.textContent = q ? '검색어에 맞는 영상이 없어요.' : '등록된 영상이 아직 없어요.';
    el.adminVideoList.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  list.forEach((video) => {
    const row = document.createElement('div');
    row.className = `manage-row${state.editingVideoId === video.id ? ' is-editing' : ''}`;

    const thumb = createThumbElement(video.youtubeId, video.title, true);
    thumb.className = 'manage-thumb';

    const info = document.createElement('div');
    info.className = 'manage-info';
    const title = document.createElement('p');
    title.className = 'manage-title';
    title.textContent = video.title;

    const sub = document.createElement('span');
    sub.className = 'manage-sub';
    sub.textContent = formatDate(video.uploadDate);
    info.append(title, sub);

    const validCats = getValidCategories(video.categoryIds);
    if (validCats.length > 0) {
      const chips = document.createElement('div');
      chips.className = 'card-chips';
      renderCategoryChipsRow(chips, video.categoryIds);
      info.appendChild(chips);
    }

    const actions = document.createElement('div');
    actions.className = 'manage-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn-ghost-sm';
    editBtn.append(ICONS.edit(), document.createTextNode('수정'));
    editBtn.addEventListener('click', () => startEditVideo(video));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-ghost-sm is-danger';
    delBtn.append(ICONS.trash(), document.createTextNode('삭제'));
    delBtn.addEventListener('click', () => confirmDeleteVideo(video));

    actions.append(editBtn, delBtn);
    row.append(thumb, info, actions);
    frag.appendChild(row);
  });

  el.adminVideoList.appendChild(frag);
}

async function handleVideoFormSubmit(event) {
  event.preventDefault();
  setInlineError(el.videoFormError, '');

  if (!state.firebaseReady || !state.user) {
    setInlineError(el.videoFormError, '먼저 방송부 계정으로 로그인해 주세요.');
    return;
  }

  const youtubeId = extractYoutubeId(el.videoUrlInput.value);
  const title = el.videoTitleInput.value.trim();
  const uploadDate = el.videoDateInput.value.trim();

  if (!youtubeId) {
    setInlineError(el.videoFormError, '올바른 유튜브 링크를 입력해 주세요. 일반 주소, 공유 링크(youtu.be), 쇼츠, 임베드 주소를 모두 쓸 수 있어요.');
    el.videoUrlInput.focus();
    return;
  }
  if (!title) {
    setInlineError(el.videoFormError, '영상 제목을 입력해 주세요.');
    el.videoTitleInput.focus();
    return;
  }
  if (!isValidDateString(uploadDate)) {
    setInlineError(el.videoFormError, '업로드 날짜를 YYYY-MM-DD 형식으로 선택하거나 입력해 주세요.');
    el.videoDateInput.focus();
    return;
  }

  const categoryIds = Array.from(state.videoFormCategoryIds);
  const isEditing = Boolean(state.editingVideoId);
  el.videoFormSubmitBtn.disabled = true;
  el.videoFormSubmitBtn.textContent = isEditing ? '저장하는 중...' : '등록하는 중...';

  try {
    if (isEditing) {
      await fb.updateDoc(fb.doc(state.db, 'videos', state.editingVideoId), {
        youtubeId,
        title,
        uploadDate,
        categoryIds,
      });
      showToast('영상 정보를 수정했어요.');
    } else {
      await fb.addDoc(fb.collection(state.db, 'videos'), {
        youtubeId,
        title,
        uploadDate,
        categoryIds,
        createdAt: fb.serverTimestamp(),
      });
      showToast('새 영상을 등록했어요.');
    }
    resetVideoForm();
    await loadArchiveData({ silent: true });
  } catch (error) {
    setInlineError(el.videoFormError, getFriendlyErrorMessage(error, '영상을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.'));
  } finally {
    el.videoFormSubmitBtn.disabled = false;
    el.videoFormSubmitBtn.textContent = state.editingVideoId ? '변경 사항 저장' : '영상 등록';
  }
}

async function confirmDeleteVideo(video) {
  const ok = await askConfirmation({
    title: '영상을 삭제할까요?',
    desc: `"${video.title}" 영상이 아카이브와 연결된 플레이리스트에서 함께 빠져요. 이 작업은 되돌릴 수 없어요.`,
    okLabel: '삭제',
  });
  if (!ok) return;

  try {
    const batch = fb.writeBatch(state.db);
    batch.delete(fb.doc(state.db, 'videos', video.id));

    // 플레이리스트에 남아 있는 영상 ID도 함께 정리
    state.playlists.forEach((pl) => {
      if (pl.videoIds.includes(video.id)) {
        batch.update(fb.doc(state.db, 'playlists', pl.id), {
          videoIds: fb.arrayRemove(video.id),
        });
      }
    });

    await batch.commit();

    if (state.editingVideoId === video.id) resetVideoForm();
    state.playlistFormVideoIds = state.playlistFormVideoIds.filter((id) => id !== video.id);
    if (state.player.open && state.player.currentVideoId === video.id) {
      closePlayerModal();
    }

    showToast('영상을 삭제했어요.');
    await loadArchiveData({ silent: true });
  } catch (error) {
    showToast(getFriendlyErrorMessage(error, '영상을 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.'), 'error');
  }
}

/* ----- 11-2. 카테고리 관리 ----- */
function renderAdminCategoryList() {
  el.adminCategoryList.replaceChildren();

  if (state.categories.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'manage-empty';
    empty.textContent = '등록된 카테고리가 아직 없어요. 위 입력 칸에서 추가해 보세요.';
    el.adminCategoryList.appendChild(empty);
    return;
  }

  // 카테고리별 연결 영상 수 집계
  const countMap = new Map();
  state.videos.forEach((v) => {
    getValidCategories(v.categoryIds).forEach((c) => {
      countMap.set(c.id, (countMap.get(c.id) || 0) + 1);
    });
  });

  state.categories.forEach((cat, idx) => {
    const row = document.createElement('div');
    const isEditing = state.editingCategoryId === cat.id;
    row.className = `manage-row cat-tone-${idx % CATEGORY_TONE_COUNT}${isEditing ? ' is-editing' : ''}`;

    if (isEditing) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cat-rename-input';
      input.value = cat.name;
      input.maxLength = 40;
      input.setAttribute('aria-label', `${cat.name} 새 이름 입력`);

      const saveRename = async () => {
        const nextName = input.value.trim();
        setInlineError(el.categoryFormError, '');
        if (!nextName) {
          setInlineError(el.categoryFormError, '카테고리 이름을 입력해 주세요.');
          input.focus();
          return;
        }
        const duplicate = state.categories.some((other) => other.id !== cat.id && other.name === nextName);
        if (duplicate) {
          setInlineError(el.categoryFormError, '같은 이름의 카테고리가 이미 있어요.');
          input.focus();
          return;
        }
        try {
          await fb.updateDoc(fb.doc(state.db, 'categories', cat.id), { name: nextName });
          state.editingCategoryId = null;
          showToast('카테고리 이름을 바꿨어요.');
          await loadArchiveData({ silent: true });
        } catch (error) {
          setInlineError(el.categoryFormError, getFriendlyErrorMessage(error, '카테고리 이름을 바꾸지 못했어요.'));
        }
      };

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveRename();
        } else if (e.key === 'Escape') {
          state.editingCategoryId = null;
          setInlineError(el.categoryFormError, '');
          renderAdminCategoryList();
        }
      });

      const actions = document.createElement('div');
      actions.className = 'manage-actions';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-primary btn-pill';
      saveBtn.textContent = '저장';
      saveBtn.addEventListener('click', saveRename);

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn-ghost-sm';
      cancelBtn.textContent = '취소';
      cancelBtn.addEventListener('click', () => {
        state.editingCategoryId = null;
        setInlineError(el.categoryFormError, '');
        renderAdminCategoryList();
      });

      actions.append(saveBtn, cancelBtn);
      row.append(input, actions);
      window.requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    } else {
      const titleGroup = document.createElement('div');
      titleGroup.className = 'cat-row-title';

      const dot = document.createElement('span');
      dot.className = 'cat-row-dot';
      dot.setAttribute('aria-hidden', 'true');

      const name = document.createElement('span');
      name.className = 'manage-title';
      name.textContent = cat.name;

      const countBadge = document.createElement('span');
      countBadge.className = 'count-badge';
      countBadge.textContent = `${countMap.get(cat.id) || 0}편`;

      titleGroup.append(dot, name, countBadge);

      const actions = document.createElement('div');
      actions.className = 'manage-actions';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn-ghost-sm';
      upBtn.disabled = idx === 0;
      upBtn.setAttribute('aria-label', `${cat.name} 위로 이동`);
      upBtn.appendChild(ICONS.up());
      upBtn.addEventListener('click', () => moveCategoryOrder(idx, -1));

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'btn-ghost-sm';
      downBtn.disabled = idx === state.categories.length - 1;
      downBtn.setAttribute('aria-label', `${cat.name} 아래로 이동`);
      downBtn.appendChild(ICONS.down());
      downBtn.addEventListener('click', () => moveCategoryOrder(idx, 1));

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-ghost-sm';
      editBtn.append(ICONS.edit(), document.createTextNode('수정'));
      editBtn.addEventListener('click', () => {
        state.editingCategoryId = cat.id;
        setInlineError(el.categoryFormError, '');
        renderAdminCategoryList();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-ghost-sm is-danger';
      delBtn.append(ICONS.trash(), document.createTextNode('삭제'));
      delBtn.addEventListener('click', () => confirmDeleteCategory(cat));

      actions.append(upBtn, downBtn, editBtn, delBtn);
      row.append(titleGroup, actions);
    }

    el.adminCategoryList.appendChild(row);
  });
}

async function handleCategoryAddSubmit(event) {
  event.preventDefault();
  setInlineError(el.categoryFormError, '');

  const name = el.categoryNameInput.value.trim();
  if (!name) {
    setInlineError(el.categoryFormError, '카테고리 이름을 입력해 주세요.');
    el.categoryNameInput.focus();
    return;
  }
  if (state.categories.some((c) => c.name === name)) {
    setInlineError(el.categoryFormError, '같은 이름의 카테고리가 이미 있어요.');
    el.categoryNameInput.focus();
    return;
  }

  const maxOrder = state.categories.reduce((max, c) => Math.max(max, c.order), -1);
  el.categoryAddBtn.disabled = true;

  try {
    await fb.addDoc(fb.collection(state.db, 'categories'), {
      name,
      order: maxOrder + 1,
    });
    el.categoryNameInput.value = '';
    showToast(`"${name}" 카테고리를 추가했어요.`);
    await loadArchiveData({ silent: true });
  } catch (error) {
    setInlineError(el.categoryFormError, getFriendlyErrorMessage(error, '카테고리를 추가하지 못했어요.'));
  } finally {
    el.categoryAddBtn.disabled = false;
  }
}

async function moveCategoryOrder(index, delta) {
  const targetIndex = index + delta;
  if (targetIndex < 0 || targetIndex >= state.categories.length) return;

  const reordered = state.categories.slice();
  const [moved] = reordered.splice(index, 1);
  reordered.splice(targetIndex, 0, moved);

  try {
    const batch = fb.writeBatch(state.db);
    reordered.forEach((cat, idx) => {
      batch.update(fb.doc(state.db, 'categories', cat.id), { order: idx });
    });
    await batch.commit();
    await loadArchiveData({ silent: true });
  } catch (error) {
    showToast(getFriendlyErrorMessage(error, '카테고리 순서를 바꾸지 못했어요.'), 'error');
  }
}

async function confirmDeleteCategory(category) {
  const ok = await askConfirmation({
    title: '카테고리를 삭제할까요?',
    desc: `"${category.name}" 카테고리를 목록에서 지워요. 이 카테고리가 붙어 있던 영상 자체는 그대로 남아요.`,
    okLabel: '삭제',
  });
  if (!ok) return;

  try {
    await fb.deleteDoc(fb.doc(state.db, 'categories', category.id));
    state.selectedCategoryIds.delete(category.id);
    state.videoFormCategoryIds.delete(category.id);
    showToast('카테고리를 삭제했어요.');
    await loadArchiveData({ silent: true });
  } catch (error) {
    showToast(getFriendlyErrorMessage(error, '카테고리를 삭제하지 못했어요.'), 'error');
  }
}

/* ----- 11-3. 플레이리스트 관리 ----- */
function resetPlaylistForm() {
  state.editingPlaylistId = null;
  state.playlistFormVideoIds = [];
  el.playlistFormTitle.textContent = '새 플레이리스트 만들기';
  el.playlistFormSubmitBtn.textContent = '플레이리스트 저장';
  el.playlistFormCancelBtn.hidden = true;
  el.playlistTitleInput.value = '';
  el.playlistDescInput.value = '';
  setInlineError(el.playlistFormError, '');
  renderPlaylistEditorLists();
  renderAdminPlaylistList();
}

function startEditPlaylist(playlist) {
  switchView('admin');
  switchAdminTab('playlists');

  state.editingPlaylistId = playlist.id;
  state.playlistFormVideoIds = getValidPlaylistVideos(playlist).map((v) => v.id);
  el.playlistFormTitle.textContent = '플레이리스트 수정';
  el.playlistFormSubmitBtn.textContent = '변경 사항 저장';
  el.playlistFormCancelBtn.hidden = false;
  el.playlistTitleInput.value = playlist.title;
  el.playlistDescInput.value = playlist.description || '';
  setInlineError(el.playlistFormError, '');
  renderPlaylistEditorLists();
  renderAdminPlaylistList();

  el.playlistForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  window.setTimeout(() => el.playlistTitleInput.focus(), 200);
}

function renderPlaylistEditorLists() {
  const videoMap = getVideoMap();
  const validSelected = state.playlistFormVideoIds
    .map((id) => videoMap.get(id))
    .filter(Boolean);
  const selectedSet = new Set(validSelected.map((v) => v.id));

  el.playlistSelectedCount.textContent = String(validSelected.length);
  el.playlistSelectedList.replaceChildren();

  if (validSelected.length === 0) {
    const hint = document.createElement('p');
    hint.className = 'queue-empty-hint';
    hint.textContent = '아래 목록에서 담을 영상을 추가해 보세요.';
    el.playlistSelectedList.appendChild(hint);
  } else {
    validSelected.forEach((video, idx) => {
      const item = document.createElement('div');
      item.className = 'queue-item';

      const num = document.createElement('span');
      num.className = 'queue-index';
      num.textContent = String(idx + 1);

      const thumb = createThumbElement(video.youtubeId, video.title, false);
      thumb.className = 'mini-thumb';

      const info = document.createElement('div');
      info.className = 'mini-info';
      const title = document.createElement('p');
      title.className = 'mini-title';
      title.textContent = video.title;
      const date = document.createElement('span');
      date.className = 'mini-date';
      date.textContent = formatDate(video.uploadDate);
      info.append(title, date);

      const controls = document.createElement('div');
      controls.className = 'queue-controls';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn-ghost-sm';
      upBtn.disabled = idx === 0;
      upBtn.setAttribute('aria-label', `${video.title} 순서 위로`);
      upBtn.appendChild(ICONS.up());
      upBtn.addEventListener('click', () => {
        const next = state.playlistFormVideoIds.filter((id) => videoMap.has(id));
        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
        state.playlistFormVideoIds = next;
        renderPlaylistEditorLists();
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'btn-ghost-sm';
      downBtn.disabled = idx === validSelected.length - 1;
      downBtn.setAttribute('aria-label', `${video.title} 순서 아래로`);
      downBtn.appendChild(ICONS.down());
      downBtn.addEventListener('click', () => {
        const next = state.playlistFormVideoIds.filter((id) => videoMap.has(id));
        [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
        state.playlistFormVideoIds = next;
        renderPlaylistEditorLists();
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn-ghost-sm is-danger';
      removeBtn.setAttribute('aria-label', `${video.title} 목록에서 빼기`);
      removeBtn.appendChild(ICONS.close());
      removeBtn.addEventListener('click', () => {
        state.playlistFormVideoIds = state.playlistFormVideoIds.filter((id) => id !== video.id);
        renderPlaylistEditorLists();
      });

      controls.append(upBtn, downBtn, removeBtn);
      item.append(num, thumb, info, controls);
      el.playlistSelectedList.appendChild(item);
    });
  }

  // 추가 가능한 영상 목록
  const q = state.playlistPickerSearch.trim().toLowerCase();
  const candidates = state.videos
    .filter((v) => !q || v.title.toLowerCase().includes(q))
    .sort((a, b) => compareVideos(a, b, 'newest'));

  el.playlistPickerList.replaceChildren();
  if (candidates.length === 0) {
    const hint = document.createElement('p');
    hint.className = 'queue-empty-hint';
    hint.textContent = q ? '검색어에 맞는 영상이 없어요.' : '등록된 영상이 아직 없어요.';
    el.playlistPickerList.appendChild(hint);
    return;
  }

  candidates.forEach((video) => {
    const row = document.createElement('div');
    row.className = 'picker-item';

    const thumb = createThumbElement(video.youtubeId, video.title, true);
    thumb.className = 'mini-thumb';

    const info = document.createElement('div');
    info.className = 'mini-info';
    const title = document.createElement('p');
    title.className = 'mini-title';
    title.textContent = video.title;
    const date = document.createElement('span');
    date.className = 'mini-date';
    date.textContent = formatDate(video.uploadDate);
    info.append(title, date);

    row.append(thumb, info);

    if (selectedSet.has(video.id)) {
      const tag = document.createElement('span');
      tag.className = 'added-tag';
      tag.textContent = '추가됨';
      row.appendChild(tag);
    } else {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'btn btn-tonal btn-pill btn-sm';
      addBtn.append(ICONS.plus(), document.createTextNode('추가'));
      addBtn.addEventListener('click', () => {
        state.playlistFormVideoIds.push(video.id);
        renderPlaylistEditorLists();
      });
      row.appendChild(addBtn);
    }

    el.playlistPickerList.appendChild(row);
  });
}

function renderAdminPlaylistList() {
  el.adminPlaylistCount.textContent = String(state.playlists.length);
  el.adminPlaylistList.replaceChildren();

  if (state.playlists.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'manage-empty';
    empty.textContent = '만들어진 플레이리스트가 아직 없어요.';
    el.adminPlaylistList.appendChild(empty);
    return;
  }

  state.playlists.forEach((playlist) => {
    const validVideos = getValidPlaylistVideos(playlist);
    const first = validVideos[0] || null;

    const row = document.createElement('div');
    row.className = `manage-row${state.editingPlaylistId === playlist.id ? ' is-editing' : ''}`;

    const thumb = first
      ? createThumbElement(first.youtubeId, playlist.title, true)
      : (() => {
        const frame = document.createElement('div');
        showThumbPlaceholder(frame);
        return frame;
      })();
    thumb.className = 'manage-thumb';

    const info = document.createElement('div');
    info.className = 'manage-info';
    const title = document.createElement('p');
    title.className = 'manage-title';
    title.textContent = playlist.title;
    const sub = document.createElement('span');
    sub.className = 'manage-sub';
    sub.textContent = `수록 영상 ${validVideos.length}편`;
    info.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'manage-actions';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn-ghost-sm';
    playBtn.append(ICONS.playFill(), document.createTextNode('재생'));
    playBtn.addEventListener('click', () => openPlaylistPlayer(playlist.id, null, playBtn));

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn-ghost-sm';
    editBtn.append(ICONS.edit(), document.createTextNode('수정'));
    editBtn.addEventListener('click', () => startEditPlaylist(playlist));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-ghost-sm is-danger';
    delBtn.append(ICONS.trash(), document.createTextNode('삭제'));
    delBtn.addEventListener('click', () => confirmDeletePlaylist(playlist));

    actions.append(playBtn, editBtn, delBtn);
    row.append(thumb, info, actions);
    el.adminPlaylistList.appendChild(row);
  });
}

async function handlePlaylistFormSubmit(event) {
  event.preventDefault();
  setInlineError(el.playlistFormError, '');

  const title = el.playlistTitleInput.value.trim();
  const description = el.playlistDescInput.value.trim();
  const videoMap = getVideoMap();
  const videoIds = state.playlistFormVideoIds.filter((id) => videoMap.has(id));

  if (!title) {
    setInlineError(el.playlistFormError, '플레이리스트 제목을 입력해 주세요.');
    el.playlistTitleInput.focus();
    return;
  }

  const isEditing = Boolean(state.editingPlaylistId);
  el.playlistFormSubmitBtn.disabled = true;
  el.playlistFormSubmitBtn.textContent = '저장하는 중...';

  try {
    if (isEditing) {
      await fb.updateDoc(fb.doc(state.db, 'playlists', state.editingPlaylistId), {
        title,
        description,
        videoIds,
      });
      showToast('플레이리스트를 수정했어요.');
    } else {
      await fb.addDoc(fb.collection(state.db, 'playlists'), {
        title,
        description,
        videoIds,
        createdAt: fb.serverTimestamp(),
      });
      showToast('새 플레이리스트를 만들었어요.');
    }
    resetPlaylistForm();
    await loadArchiveData({ silent: true });
  } catch (error) {
    setInlineError(el.playlistFormError, getFriendlyErrorMessage(error, '플레이리스트를 저장하지 못했어요.'));
  } finally {
    el.playlistFormSubmitBtn.disabled = false;
    el.playlistFormSubmitBtn.textContent = state.editingPlaylistId ? '변경 사항 저장' : '플레이리스트 저장';
  }
}

async function confirmDeletePlaylist(playlist) {
  const ok = await askConfirmation({
    title: '플레이리스트를 삭제할까요?',
    desc: `"${playlist.title}" 플레이리스트를 지워요. 안에 담겨 있던 영상들은 그대로 남아요.`,
    okLabel: '삭제',
  });
  if (!ok) return;

  try {
    await fb.deleteDoc(fb.doc(state.db, 'playlists', playlist.id));
    if (state.editingPlaylistId === playlist.id) resetPlaylistForm();
    showToast('플레이리스트를 삭제했어요.');
    await loadArchiveData({ silent: true });
  } catch (error) {
    showToast(getFriendlyErrorMessage(error, '플레이리스트를 삭제하지 못했어요.'), 'error');
  }
}

/* --------------------------------------------------------------------------
   12. 커스텀 UI 컴포넌트 (정렬 드롭다운 · 날짜 선택 달력)
   -------------------------------------------------------------------------- */
function getSortOptions() {
  return Array.from(el.sortDropdownMenu.querySelectorAll('.dropdown-option'));
}

function syncSheetBackdrop() {
  const anySheetOpen = state.sortDropdownOpen || state.datePickerOpen;
  el.sheetBackdrop.hidden = !anySheetOpen;
}

function setSortDropdownOpen(open, focusOption = false) {
  state.sortDropdownOpen = open;
  el.sortDropdownTrigger.setAttribute('aria-expanded', String(open));
  el.sortDropdownMenu.hidden = !open;
  syncSheetBackdrop();
  if (open && focusOption) {
    const options = getSortOptions();
    const selected = options.find((opt) => opt.dataset.value === state.sortOrder) || options[0];
    if (selected) window.requestAnimationFrame(() => selected.focus());
  }
}

function selectSortOrder(nextValue) {
  const normalized = nextValue === 'oldest' ? 'oldest' : 'newest';
  const labelText = normalized === 'oldest' ? '오래된순' : '최신순';
  state.sortOrder = normalized;
  el.sortDropdownLabel.textContent = labelText;
  el.sortDropdownTrigger.setAttribute('aria-label', `정렬 순서: ${labelText}`);

  getSortOptions().forEach((opt) => {
    const selected = opt.dataset.value === normalized;
    opt.classList.toggle('is-selected', selected);
    opt.setAttribute('aria-selected', String(selected));
  });

  setSortDropdownOpen(false);
  el.sortDropdownTrigger.focus();
  renderVideoView();
}

function setDatePickerOpen(open) {
  state.datePickerOpen = open;
  el.datePickerToggle.setAttribute('aria-expanded', String(open));
  el.datePickerPopover.hidden = !open;
  syncSheetBackdrop();
  if (open) {
    const current = el.videoDateInput.value.trim();
    if (isValidDateString(current)) {
      const [y, m] = current.split('-').map(Number);
      state.calViewYear = y;
      state.calViewMonth = m - 1;
    } else {
      const now = new Date();
      state.calViewYear = now.getFullYear();
      state.calViewMonth = now.getMonth();
    }
    renderCalendar();
  }
}

function renderCalendar() {
  const year = state.calViewYear;
  const month = state.calViewMonth;
  el.calMonthLabel.textContent = `${year}년 ${month + 1}월`;
  el.calDaysGrid.replaceChildren();

  const firstDayOfWeek = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();

  const todayStr = getTodayInputValue();
  const selectedStr = el.videoDateInput.value.trim();

  const formatCell = (y, mZero, d) => {
    const dt = new Date(y, mZero, d);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  };

  for (let i = 0; i < 42; i += 1) {
    let cellYear = year;
    let cellMonth = month;
    let cellDay;
    let isOutside = false;

    if (i < firstDayOfWeek) {
      cellDay = prevMonthDays - firstDayOfWeek + 1 + i;
      cellMonth = month - 1;
      isOutside = true;
    } else if (i >= firstDayOfWeek + daysInMonth) {
      cellDay = i - (firstDayOfWeek + daysInMonth) + 1;
      cellMonth = month + 1;
      isOutside = true;
    } else {
      cellDay = i - firstDayOfWeek + 1;
    }

    const iso = formatCell(cellYear, cellMonth, cellDay);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-day';
    if (isOutside) btn.classList.add('is-outside');
    if (iso === todayStr) btn.classList.add('is-today');
    if (iso === selectedStr) btn.classList.add('is-selected');
    btn.textContent = String(cellDay);
    btn.setAttribute('aria-label', `${formatDate(iso)} 선택`);
    if (iso === selectedStr) btn.setAttribute('aria-pressed', 'true');

    btn.addEventListener('click', () => {
      el.videoDateInput.value = iso;
      setDatePickerOpen(false);
      el.datePickerToggle.focus();
    });
    el.calDaysGrid.appendChild(btn);
  }
}

/* --------------------------------------------------------------------------
   13. 이벤트 리스너 바인딩
   -------------------------------------------------------------------------- */
function bindEvents() {
  // 헤더 및 내비게이션
  el.brandHomeBtn.addEventListener('click', () => {
    switchView('videos');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  el.tabVideos.addEventListener('click', () => switchView('videos'));
  el.tabPlaylists.addEventListener('click', () => switchView('playlists'));
  el.mobileTabVideos.addEventListener('click', () => {
    switchView('videos');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  el.mobileTabPlaylists.addEventListener('click', () => {
    switchView('playlists');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  el.mobileTabAdmin.addEventListener('click', () => {
    switchView('admin');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  el.sheetBackdrop.addEventListener('click', () => {
    if (state.sortDropdownOpen) setSortDropdownOpen(false);
    if (state.datePickerOpen) setDatePickerOpen(false);
  });
  el.openLoginBtn.addEventListener('click', openLoginModal);
  el.openAdminBtn.addEventListener('click', () => {
    if (state.activeView === 'admin') {
      switchView('videos');
    } else {
      switchView('admin');
    }
  });
  el.backToArchiveBtn.addEventListener('click', () => switchView('videos'));

  // 로그아웃
  el.logoutBtn.addEventListener('click', async () => {
    if (!state.auth || !fb) return;
    try {
      await fb.signOut(state.auth);
      showToast('로그아웃했어요.');
    } catch {
      showToast('로그아웃 중 문제가 생겼어요. 다시 시도해 주세요.', 'error');
    }
  });

  // 검색 · 정렬 · 초기화
  el.videoSearchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderVideoView();
  });
  el.clearSearchBtn.addEventListener('click', () => {
    state.searchQuery = '';
    el.videoSearchInput.value = '';
    renderVideoView();
    el.videoSearchInput.focus();
  });
  // 커스텀 정렬 드롭다운 제어
  el.sortDropdownTrigger.addEventListener('click', () => {
    setSortDropdownOpen(!state.sortDropdownOpen, false);
  });
  el.sortDropdownTrigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSortDropdownOpen(true, true);
    } else if (e.key === 'Escape' && state.sortDropdownOpen) {
      e.preventDefault();
      setSortDropdownOpen(false);
    }
  });
  el.sortDropdownMenu.addEventListener('click', (e) => {
    const opt = e.target.closest('.dropdown-option');
    if (opt && opt.dataset.value) {
      selectSortOrder(opt.dataset.value);
    }
  });
  el.sortDropdownMenu.addEventListener('keydown', (e) => {
    const options = getSortOptions();
    const currentIdx = options.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      options[(currentIdx + 1) % options.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      options[(currentIdx - 1 + options.length) % options.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      options[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      options[options.length - 1].focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (document.activeElement?.dataset?.value) {
        selectSortOrder(document.activeElement.dataset.value);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSortDropdownOpen(false);
      el.sortDropdownTrigger.focus();
    }
  });

  // 커스텀 날짜 선택 달력 제어
  el.datePickerToggle.addEventListener('click', () => {
    setDatePickerOpen(!state.datePickerOpen);
  });
  el.calPrevYear.addEventListener('click', () => {
    state.calViewYear -= 1;
    renderCalendar();
  });
  el.calPrevMonth.addEventListener('click', () => {
    state.calViewMonth -= 1;
    if (state.calViewMonth < 0) {
      state.calViewMonth = 11;
      state.calViewYear -= 1;
    }
    renderCalendar();
  });
  el.calNextMonth.addEventListener('click', () => {
    state.calViewMonth += 1;
    if (state.calViewMonth > 11) {
      state.calViewMonth = 0;
      state.calViewYear += 1;
    }
    renderCalendar();
  });
  el.calNextYear.addEventListener('click', () => {
    state.calViewYear += 1;
    renderCalendar();
  });
  el.calTodayBtn.addEventListener('click', () => {
    el.videoDateInput.value = getTodayInputValue();
    setDatePickerOpen(false);
    el.datePickerToggle.focus();
  });
  el.calCloseBtn.addEventListener('click', () => {
    setDatePickerOpen(false);
    el.datePickerToggle.focus();
  });

  // 바깥 영역 클릭 시 열려 있는 커스텀 드롭다운·달력 닫기
  document.addEventListener('click', (e) => {
    if (state.sortDropdownOpen && !el.sortDropdown.contains(e.target)) {
      setSortDropdownOpen(false);
    }
    if (state.datePickerOpen && !el.datePicker.contains(e.target)) {
      setDatePickerOpen(false);
    }
  });

  el.resetFiltersBtn.addEventListener('click', resetFilters);
  if (el.replaySkeletonBtn) {
    el.replaySkeletonBtn.addEventListener('click', () => playSkeletonTransition(950));
  }

  // 관리자 세부 탭
  el.adminTabVideos.addEventListener('click', () => switchAdminTab('videos'));
  el.adminTabCategories.addEventListener('click', () => switchAdminTab('categories'));
  el.adminTabPlaylists.addEventListener('click', () => switchAdminTab('playlists'));

  // 관리자: 영상 폼
  el.videoUrlInput.addEventListener('input', () => updateVideoLinkPreview({ autoFetch: true }));
  el.videoRefetchBtn.addEventListener('click', () => {
    const id = extractYoutubeId(el.videoUrlInput.value);
    if (id) fetchYoutubeMetadata(id, { force: true });
  });
  el.videoYearApplyBtn.addEventListener('click', () => {
    if (!state.detectedTitleYear) return;
    const nextDate = `${state.detectedTitleYear}-01-01`;
    el.videoDateInput.value = nextDate;
    state.lastAutoDate = nextDate;
    showToast(`${state.detectedTitleYear}년으로 맞췄어요. 필요하면 월·일도 수정해 주세요.`);
  });
  el.videoForm.addEventListener('submit', handleVideoFormSubmit);
  el.videoFormCancelBtn.addEventListener('click', resetVideoForm);
  el.adminVideoSearch.addEventListener('input', (e) => {
    state.adminVideoSearch = e.target.value;
    renderAdminVideoList();
  });

  // 관리자: 카테고리 폼
  el.categoryAddForm.addEventListener('submit', handleCategoryAddSubmit);

  // 관리자: 플레이리스트 폼
  el.playlistForm.addEventListener('submit', handlePlaylistFormSubmit);
  el.playlistFormCancelBtn.addEventListener('click', resetPlaylistForm);
  el.playlistPickerSearch.addEventListener('input', (e) => {
    state.playlistPickerSearch = e.target.value;
    renderPlaylistEditorLists();
  });

  // 재생 모달 제어
  el.playerCloseBtn.addEventListener('click', closePlayerModal);
  el.playerModal.addEventListener('click', (e) => {
    if (e.target === el.playerModal) closePlayerModal();
  });
  el.playerPrevBtn.addEventListener('click', () => {
    const playlist = state.playlists.find((p) => p.id === state.player.playlistId);
    const idx = state.player.queue.findIndex((v) => v.id === state.player.currentVideoId);
    if (playlist && idx > 0) {
      const prev = state.player.queue[idx - 1];
      state.player.currentVideoId = prev.id;
      renderPlayerModal(prev, playlist);
    }
  });
  el.playerNextBtn.addEventListener('click', () => {
    const playlist = state.playlists.find((p) => p.id === state.player.playlistId);
    const idx = state.player.queue.findIndex((v) => v.id === state.player.currentVideoId);
    if (playlist && idx >= 0 && idx < state.player.queue.length - 1) {
      const next = state.player.queue[idx + 1];
      state.player.currentVideoId = next.id;
      renderPlayerModal(next, playlist);
    }
  });

  // 로그인 모달 제어
  el.loginCloseBtn.addEventListener('click', closeLoginModal);
  el.loginCancelBtn.addEventListener('click', closeLoginModal);
  el.loginModal.addEventListener('click', (e) => {
    if (e.target === el.loginModal) closeLoginModal();
  });
  el.togglePasswordBtn.addEventListener('click', () => {
    const isHidden = el.loginPasswordInput.type === 'password';
    el.loginPasswordInput.type = isHidden ? 'text' : 'password';
    el.togglePasswordBtn.classList.toggle('is-showing', isHidden);
    el.togglePasswordBtn.setAttribute('aria-label', isHidden ? '비밀번호 숨기기' : '비밀번호 보기');
  });
  el.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setInlineError(el.loginError, '');

    if (!state.firebaseReady || !state.auth || !fb) {
      setInlineError(el.loginError, '아직 영상 저장소 연결 설정이 끝나지 않았어요.');
      return;
    }

    const email = el.loginEmailInput.value.trim();
    const password = el.loginPasswordInput.value;

    if (!email || !password) {
      setInlineError(el.loginError, '이메일과 비밀번호를 모두 입력해 주세요.');
      return;
    }

    el.loginSubmitBtn.disabled = true;
    el.loginSubmitBtn.textContent = '로그인 중...';

    try {
      await fb.signInWithEmailAndPassword(state.auth, email, password);
      closeLoginModal();
      showToast('방송부 관리자 계정으로 로그인했어요.');
    } catch (error) {
      setInlineError(el.loginError, getFriendlyErrorMessage(error, '로그인하지 못했어요. 잠시 후 다시 시도해 주세요.'));
      el.loginPasswordInput.focus();
      el.loginPasswordInput.select();
    } finally {
      el.loginSubmitBtn.disabled = false;
      el.loginSubmitBtn.textContent = '로그인';
    }
  });

  // 삭제 확인 대화상자
  el.confirmCancelBtn.addEventListener('click', () => finishConfirmation(false));
  el.confirmOkBtn.addEventListener('click', () => finishConfirmation(true));
  el.confirmModal.addEventListener('click', (e) => {
    if (e.target === el.confirmModal) finishConfirmation(false);
  });

  // 키보드: Escape로 팝오버/최상위 모달 닫기 + 모달 내부 Tab 포커스 유지
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.datePickerOpen) {
        e.preventDefault();
        setDatePickerOpen(false);
        el.datePickerToggle.focus();
        return;
      }
      if (state.sortDropdownOpen) {
        e.preventDefault();
        setSortDropdownOpen(false);
        el.sortDropdownTrigger.focus();
        return;
      }
    }

    const activeModal = getActiveModal();
    if (!activeModal) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      if (activeModal === el.confirmModal) finishConfirmation(false);
      else if (activeModal === el.loginModal) closeLoginModal();
      else if (activeModal === el.playerModal) closePlayerModal();
      return;
    }

    if (e.key === 'Tab') {
      const focusable = Array.from(
        activeModal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])')
      ).filter((node) => node.offsetParent !== null);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
}

/* --------------------------------------------------------------------------
   13. 앱 시작
   -------------------------------------------------------------------------- */
function bootstrap() {
  initTheme();
  el.videoDateInput.value = getTodayInputValue();
  bindEvents();
  initFirebase();
}

bootstrap();
