const ROOT = document.getElementById('app');
const PROFILES_PANEL = document.getElementById('profiles-panel');
const WEEK_NAMES = ['깨어 기다리는 마음', '다시 걷는 믿음', '위로와 소망', '성탄을 향한 기쁨'];
const ENC_KEY_STORAGE = 'advent_enc_key';
let days = [];
let weekly = [];
let profiles = [];
let memoryState = { drafts: {}, completed: {}, weeklyDrafts: {} };
let encryptionKey = null;
let authenticated = false;
let shownDate = '';
let draftTimer;
let draftQueue = Promise.resolve();

async function post(path, value = {}) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(value),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '연결을 확인해 주세요.');
  return result;
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}
function fromBase64(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function deriveAuthKey(nickname, password) {
  const data = new TextEncoder().encode(`auth:${nickname}:${password}`);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
async function deriveEncryptionKey(nickname, password) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  const salt = enc.encode(`incheon-advent-2026:${nickname}`);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}
async function persistSessionKey(key) {
  encryptionKey = key;
  const raw = await crypto.subtle.exportKey('raw', key);
  sessionStorage.setItem(ENC_KEY_STORAGE, toBase64(new Uint8Array(raw)));
}
async function restoreSessionKey() {
  const saved = sessionStorage.getItem(ENC_KEY_STORAGE);
  if (!saved) return null;
  try {
    return await crypto.subtle.importKey('raw', fromBase64(saved), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  } catch {
    return null;
  }
}
function clearSessionKey() {
  encryptionKey = null;
  sessionStorage.removeItem(ENC_KEY_STORAGE);
}
async function encryptPayload(obj) {
  if (!encryptionKey) throw new Error('암호화 키가 없어요. 다시 로그인해 주세요.');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encryptionKey, data);
  return { iv: toBase64(iv), ct: toBase64(new Uint8Array(ct)) };
}
async function decryptPayload(blob, fallback) {
  if (!blob || !blob.iv || !blob.ct || !encryptionKey) return fallback;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(blob.iv) },
      encryptionKey,
      fromBase64(blob.ct)
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return fallback;
  }
}
async function decryptState(rawState) {
  const drafts = {};
  for (const [date, blob] of Object.entries(rawState.drafts || {})) {
    drafts[date] = blob && blob.iv ? await decryptPayload(blob, { answer: '', reflection: '' }) : blob;
  }
  const weeklyDrafts = {};
  for (const [week, blob] of Object.entries(rawState.weeklyDrafts || {})) {
    weeklyDrafts[week] = blob && blob.iv ? await decryptPayload(blob, { reflection: '', prayerTopic: '' }) : blob;
  }
  return {
    nickname: rawState.nickname || '',
    completed: rawState.completed || {},
    drafts,
    weeklyDrafts,
  };
}

// The season moves from Advent purple to Christmas white, one day at a time.
const COLOR_STOPS = [
  { day: 1, color: '#4b2b68' },
  { day: 9, color: '#a98ac7' },
  { day: 19, color: '#e2d7ee' },
  { day: 27, color: '#ffffff' },
];
function rgb(hex) { return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); }
function hex(channels) { return '#' + channels.map((n) => Math.round(n).toString(16).padStart(2, '0')).join(''); }
function blend(a, b, amount) { return hex(rgb(a).map((channel, i) => channel + (rgb(b)[i] - channel) * amount)); }
function luminance(color) {
  const linear = rgb(color).map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
function seasonalColor(day) {
  const bounded = Math.max(1, Math.min(27, day));
  const end = COLOR_STOPS.findIndex((stop) => stop.day >= bounded);
  if (end <= 0) return COLOR_STOPS[0].color;
  const start = COLOR_STOPS[end - 1];
  const finish = COLOR_STOPS[end];
  return blend(start.color, finish.color, (bounded - start.day) / (finish.day - start.day));
}
function seasonDay(date) {
  if (date <= '2026-11-29') return 1;
  if (date >= '2026-12-25') return 27;
  const [year, month, day] = date.split('-').map(Number);
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(2026, 10, 29)) / 86400000) + 1;
}
function applyTheme(day) {
  const surface = seasonalColor(day);
  const light = luminance(surface) > 0.24;
  const root = document.documentElement;
  root.style.setProperty('--season-color', surface);
  root.style.setProperty('--season-ink', light ? '#321d49' : '#ffffff');
  root.style.setProperty('--season-muted', light ? '#5e4b70' : '#e8dbee');
  root.style.setProperty('--season-highlight', light ? '#5c347b' : '#edceff');
  root.style.setProperty('--season-border', light ? '#cdbadb' : '#b697ce');
  root.dataset.seasonLight = String(light);
  document.querySelector('meta[name="theme-color"]').content = surface;
}

function koreaDate() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const field = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${field.year}-${field.month}-${field.day}`;
}
function readState() {
  return memoryState;
}
function writeState(state) {
  memoryState = state;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}
function displayDate(date) {
  const [, , month, day] = date.match(/^(\d{4})-(\d{2})-(\d{2})$/) || [];
  return `${Number(month)}월 ${Number(day)}일`;
}
function questionParts(prompt) {
  const parts = prompt.split(/\[\s*\]/);
  return [parts[0] || '', parts[1] || ''];
}
function routeDay() {
  const m = location.hash.match(/^#\/day\/(\d+)$/);
  return m ? days.find((d) => d.day === Number(m[1])) : null;
}
function routeWeek() {
  const m = location.hash.match(/^#\/week\/([1-4])$/);
  return m ? weekly.find((item) => item.week === Number(m[1])) : null;
}
function saveDraft(day, answer, reflection, immediately = false) {
  const state = readState();
  state.drafts[day.date] = { answer, reflection };
  writeState(state);
  clearTimeout(draftTimer);
  const send = () => {
    draftQueue = draftQueue
      .catch(() => {})
      .then(async () => {
        const encrypted = await encryptPayload({ answer, reflection });
        return post('/api/draft', { date: day.date, encrypted });
      });
    return draftQueue;
  };
  if (immediately) return send();
  draftTimer = setTimeout(() => {
    send()
      .then(() => {
        const note = document.getElementById('save-note');
        if (note) note.textContent = '작성 내용이 암호화되어 저장되었어요.';
      })
      .catch(() => {
        const note = document.getElementById('save-note');
        if (note) note.textContent = '저장하지 못했어요. 연결을 확인하고 다시 시도해 주세요.';
      });
  }, 300);
  return Promise.resolve();
}
function saveWeeklyDraft(item, reflection, prayerTopic, immediately = false) {
  const state = readState();
  state.weeklyDrafts ||= {};
  state.weeklyDrafts[item.week] = { reflection, prayerTopic };
  writeState(state);
  clearTimeout(draftTimer);
  const send = () => {
    draftQueue = draftQueue
      .catch(() => {})
      .then(async () => {
        const encrypted = await encryptPayload({ reflection, prayerTopic });
        return post('/api/weekly-draft', { week: item.week, encrypted });
      });
    return draftQueue;
  };
  if (immediately) return send();
  draftTimer = setTimeout(() => {
    send()
      .then(() => {
        const note = document.getElementById('weekly-save-note');
        if (note) note.textContent = '작성 내용이 암호화되어 저장되었어요.';
      })
      .catch(() => {
        const note = document.getElementById('weekly-save-note');
        if (note) note.textContent = '저장하지 못했어요. 연결을 확인하고 다시 시도해 주세요.';
      });
  }, 300);
  return Promise.resolve();
}
function completedCount(state) {
  return days.filter((d) => state.completed[d.date] === true).length;
}
function renderProfiles() {
  if (!PROFILES_PANEL) return;
  const currentName = authenticated ? readState().nickname : '';
  const listHtml = profiles.length
    ? `<ul class="profiles-list">${profiles
        .map((p) => {
          const isMe = currentName && p.nickname === currentName;
          const clickable = !authenticated;
          return `<li class="profile-item ${isMe ? 'is-me' : ''} ${clickable ? 'is-clickable' : ''}" data-nickname="${escapeHtml(p.nickname)}"><span class="profile-name">${escapeHtml(p.nickname)}</span><span class="profile-days">${p.completedCount}일 달성</span></li>`;
        })
        .join('')}</ul>`
    : '<p class="profiles-empty">아직 생성된 닉네임이 없어요.</p>';
  PROFILES_PANEL.innerHTML = `<h2>참여 닉네임 (${profiles.length})</h2>${listHtml}`;
}
async function refreshProfiles() {
  try {
    const res = await fetch('/api/profiles', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    profiles = data.profiles || [];
    renderProfiles();
  } catch {
    // ignore background refresh error
  }
}
function renderLogin() {
  applyTheme(seasonDay(koreaDate()));
  ROOT.innerHTML = `<section class="hero login-hero"><p class="season">기다림 사이로, 예수님</p><h1>2026 인천교회<br>청년회 대림절 묵상</h1><p class="hero-desc">하루 한 절, 마음을 채우는 27일의 대림절 여정</p></section><div class="main-content"><form id="login-form" class="content-card login-card"><h2>나의 닉네임 입력</h2><label for="login-nickname" class="login-label">닉네임</label><input id="login-nickname" class="answer-input login-input" type="text" maxlength="20" autocomplete="off" placeholder="예: 홍길동" required><label for="login-password" class="login-label">개인 암호 (3자 이상)</label><input id="login-password" class="answer-input login-input login-pin" type="text" minlength="3" maxlength="40" autocomplete="off" placeholder="•••" required aria-describedby="login-help"><p id="login-help" class="help">입력한 비밀번호로 묵상 글이 암호화되어 호스트를 포함한 다른 사람은 내용을 볼 수 없어요.</p><button type="submit" class="primary-btn login-submit">내 기록 열기</button><p id="login-feedback" class="feedback error" role="alert"></p></form></div>`;
  document.getElementById('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const nickname = document.getElementById('login-nickname').value.trim();
    const password = document.getElementById('login-password').value;
    const feedback = document.getElementById('login-feedback');
    if (!nickname || nickname.length > 20) {
      feedback.textContent = '닉네임을 1~20자로 입력해 주세요.';
      return;
    }
    if (password.length < 3) {
      feedback.textContent = '암호를 3자 이상 입력해 주세요.';
      return;
    }
    const button = document.querySelector('.login-submit');
    button.disabled = true;
    feedback.textContent = '';
    try {
      const [authKey, encKey] = await Promise.all([
        deriveAuthKey(nickname, password),
        deriveEncryptionKey(nickname, password),
      ]);
      await post('/api/login', { nickname, authKey });
      await persistSessionKey(encKey);
      const response = await fetch('/api/state', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('기록을 불러오지 못했어요.');
      writeState(await decryptState(await response.json()));
      authenticated = true;
      await refreshProfiles();
      render();
    } catch (error) {
      clearSessionKey();
      feedback.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
function renderHome() {
  const state = readState();
  const today = koreaDate();
  applyTheme(seasonDay(today));
  shownDate = today;
  const todayDay = days.find((d) => d.date === today);
  const count = completedCount(state);
  const todaySection = todayDay
    ? `<div class="today-card"><span class="pill">오늘의 묵상</span><p class="today-date">${escapeHtml(displayDate(todayDay.date))} · ${todayDay.day}일차</p><h3>${escapeHtml(todayDay.title)}</h3><a class="primary-btn" href="#/day/${todayDay.day}">${state.completed[today] ? '다시 묵상하기' : '오늘 묵상 시작하기'} <span aria-hidden="true">→</span></a></div>`
    : `<div class="offseason"><strong>${today < days[0].date ? '11월 29일에 시작해요' : '2026년 대림절 묵상 기간이 끝났어요'}</strong><p>${today < days[0].date ? '모든 묵상은 미리 읽어볼 수 있어요. 당일 참여 기록은 각 날짜에 완료해야 남아요.' : '작성한 묵상과 완료 기록은 아래 목록에서 계속 확인할 수 있어요.'}</p></div>`;
  let priorWeek = 0;
  const list = days
    .map((day) => {
      let heading = '';
      if (day.week !== priorWeek) {
        priorWeek = day.week;
        heading = `<h3 class="week-heading">${day.week}주 · ${WEEK_NAMES[day.week - 1]}</h3>`;
      }
      const complete = state.completed[day.date] === true;
      const drafted = !!state.drafts[day.date] && (state.drafts[day.date].answer?.trim() || state.drafts[day.date].reflection?.trim());
      const status = complete ? '<span class="status complete">✓ 완료</span>' : day.date === today ? '<span class="status today">오늘</span>' : drafted ? '<span class="status">작성 중</span>' : '';
      const dayColor = seasonalColor(day.day);
      const dayInk = luminance(dayColor) > 0.24 ? '#321d49' : '#ffffff';
      const weeklyItem = weekly.find((item) => item.date === day.date);
      const weeklyDraft = weeklyItem && state.weeklyDrafts?.[weeklyItem.week];
      const weeklyStatus = weeklyDraft && (weeklyDraft.reflection?.trim() || weeklyDraft.prayerTopic?.trim()) ? '작성 중' : '추가 묵상';
      const weeklyLink = weeklyItem
        ? `<a class="day-row weekly-row" href="#/week/${weeklyItem.week}" aria-label="${weeklyItem.week}주 종합 묵상, ${escapeHtml(weeklyItem.title)}"><span class="day-number weekly-number">✦</span><span class="day-copy"><p class="day-date">${weeklyItem.week}주 종합 묵상 · ${escapeHtml(displayDate(weeklyItem.date))}</p><p class="day-title">${escapeHtml(weeklyItem.title)}</p></span><span class="status">${weeklyStatus}</span><span class="chevron" aria-hidden="true">›</span></a>`
        : '';
      return `${heading}<a class="day-row ${day.date === today ? 'today' : ''}" href="#/day/${day.day}" aria-label="${escapeHtml(displayDate(day.date))}, ${escapeHtml(day.title)}${complete ? ', 완료' : ''}" style="--day-color:${dayColor};--day-ink:${dayInk}"><span class="day-number">${String(day.day).padStart(2, '0')}</span><span class="day-copy"><p class="day-date">${escapeHtml(displayDate(day.date))} · ${day.day}일차</p><p class="day-title">${escapeHtml(day.title)}</p></span>${status}<span class="chevron" aria-hidden="true">›</span></a>${weeklyLink}`;
    })
    .join('');
  ROOT.innerHTML = `<section class="hero"><p class="season">2026 인천교회 청년회 대림절 묵상</p><h1>기다림 사이로,<br><em>예수님</em></h1><p class="hero-desc">하루 한 절, 마음을 채우는 27일의 대림절 여정</p></section><div class="main-content"><section class="progress-card" aria-label="묵상 완료 현황"><p class="section-kicker">${state.nickname ? `${escapeHtml(state.nickname)}님의 대림절 기록` : '나의 대림절 기록'}</p><div class="progress-heading"><strong>27일 중 ${count}일 완료</strong><span>${Math.round((count / 27) * 100)}%</span></div><div class="progress-track" role="progressbar" aria-valuenow="${count}" aria-valuemin="0" aria-valuemax="27" aria-label="묵상 완료 일수"><div class="progress-fill" style="width:${(count / 27) * 100}%"></div></div><p class="progress-note">각 날짜에 두 빈칸을 채우고 완료 버튼을 눌러야 기록돼요.<br>작성 내용은 암호화되어 본인만 볼 수 있으며, 같은 닉네임과 비밀번호로 이어져요.</p><div class="profile-actions"><button type="button" class="switch-code">다른 닉네임으로 접속하기</button><button type="button" class="delete-profile">이 닉네임 기록 삭제</button></div></section><section><div class="section-title"><h2>오늘의 묵상</h2></div>${todaySection}</section><section id="all-days"><div class="section-title"><h2>전체 묵상</h2><span>총 27일</span></div><div class="day-list">${list}</div></section></div>`;
}
function renderDetail(day) {
  applyTheme(day.day);
  const state = readState();
  const draft = state.drafts[day.date] || { answer: '', reflection: '' };
  const isToday = day.date === koreaDate();
  shownDate = koreaDate();
  const [p1before, p1after] = questionParts(day.prompt1);
  const [p2before, p2after] = questionParts(day.prompt2);
  ROOT.innerHTML = `<div class="detail-top"><a class="back-link" href="#/">← 전체 묵상 목록</a><button type="button" class="switch-code detail-switch">닉네임 바꾸기</button><p class="detail-meta">DAY ${String(day.day).padStart(2, '0')} · ${escapeHtml(displayDate(day.date))}${isToday ? ' · 오늘' : ''}</p><h1>${escapeHtml(day.title)}</h1></div><div class="detail-content">${state.completed[day.date] ? '<div class="complete-banner">✓ 당일 묵상 완료 기록이 남아 있어요.</div>' : ''}<section class="content-card"><h2>오늘의 말씀</h2><p class="verse">“${escapeHtml(day.verse)}”</p><p class="reference">${escapeHtml(day.reference)} · 개역개정</p></section><section class="content-card"><h2>오늘의 묵상</h2><p class="meditation">${escapeHtml(day.meditation)}</p></section><section class="content-card"><h2>내 마음 채우기</h2><div class="question"><h3>① 말씀 빈칸</h3><p class="prompt">${escapeHtml(p1before)}<strong>[　　　　　]</strong>${escapeHtml(p1after)}</p><label for="answer" class="help">빈칸에 들어갈 말씀을 적어 보세요.</label><input id="answer" class="answer-input" autocomplete="off" maxlength="100" placeholder="말씀 속 표현 입력"><button type="button" id="check-answer" class="check-btn">정답 확인</button><p id="answer-feedback" class="feedback" role="status"></p></div><div class="question"><h3>② 나의 묵상</h3><p class="prompt">${escapeHtml(p2before)}<strong>[　　　　　]</strong>${escapeHtml(p2after)}</p><label for="reflection" class="help">내 생각이나 마음을 자유롭게 적어 보세요. 정답은 없어요.</label><textarea id="reflection" class="reflection-input" maxlength="2000" placeholder="지금의 마음을 솔직하게 적어 주세요."></textarea></div></section><section class="content-card prayer-card"><h2>짧은 묵상기도</h2><p class="prayer-text">${escapeHtml(day.prayer)}</p></section><div class="actions"><button type="button" id="complete" class="primary-btn">${isToday ? '오늘의 묵상 완료하기' : '묵상 기록 저장'}</button><button type="button" id="back" class="secondary-btn">전체 목록으로 돌아가기</button></div><p id="save-note" class="save-note" role="status"></p><p id="action-feedback" class="notice" role="status" hidden></p></div>`;
  const weeklyItem = weekly.find((item) => item.date === day.date);
  if (weeklyItem) {
    document.querySelector('.detail-content').insertAdjacentHTML(
      'beforeend',
      `<a class="weekly-next" href="#/week/${weeklyItem.week}"><span>${weeklyItem.week}주 종합 묵상</span><strong>${escapeHtml(weeklyItem.title)}</strong><span aria-hidden="true">이어 읽기 →</span></a>`
    );
  }
  const answerEl = document.getElementById('answer');
  const reflectionEl = document.getElementById('reflection');
  answerEl.value = draft.answer || '';
  reflectionEl.value = draft.reflection || '';
  function persist(immediately = false) {
    document.getElementById('save-note').textContent = '저장 중이에요…';
    return saveDraft(day, answerEl.value, reflectionEl.value, immediately);
  }
  answerEl.addEventListener('input', () => {
    persist();
    document.getElementById('answer-feedback').textContent = '';
  });
  reflectionEl.addEventListener('input', () => persist());
  document.getElementById('check-answer').addEventListener('click', async () => {
    const feedback = document.getElementById('answer-feedback');
    try {
      const result = await post('/api/check', { date: day.date, answer: answerEl.value });
      feedback.textContent = result.correct ? '맞았어요! 말씀을 잘 찾았어요.' : '말씀을 다시 읽고 빈칸을 고쳐 보세요.';
      feedback.className = `feedback ${result.correct ? 'ok' : 'error'}`;
    } catch (error) {
      feedback.textContent = error.message;
      feedback.className = 'feedback error';
    }
  });
  document.getElementById('complete').addEventListener('click', async () => {
    const button = document.getElementById('complete');
    button.disabled = true;
    const feedback = document.getElementById('action-feedback');
    feedback.hidden = false;
    try {
      await persist(true);
      document.getElementById('save-note').textContent = '작성 내용이 암호화되어 저장되었어요.';
      const encrypted = await encryptPayload({ answer: answerEl.value, reflection: reflectionEl.value });
      const result = await post('/api/complete', {
        date: day.date,
        answer: answerEl.value,
        hasReflection: Boolean(reflectionEl.value.trim()),
        encrypted,
      });
      if (!result.completed) {
        feedback.textContent =
          result.reason === 'date'
            ? '묵상은 기록되었어요. 당일 참여 기록에는 포함되지 않아요.'
            : result.reason === 'answer'
              ? '말씀 빈칸을 다시 확인해 주세요. 답을 고친 뒤 완료할 수 있어요.'
              : '나의 묵상을 한 글자 이상 적어 주세요.';
        if (result.reason === 'date') button.textContent = '묵상 기록 저장';
        return;
      }
      const next = readState();
      next.completed[day.date] = true;
      writeState(next);
      refreshProfiles();
      feedback.textContent = '오늘의 묵상이 완료되었어요. 완료 기록에 반영했어요.';
      if (!document.querySelector('.complete-banner')) {
        const banner = document.createElement('div');
        banner.className = 'complete-banner';
        banner.textContent = '✓ 당일 묵상 완료 기록이 남아 있어요.';
        document.querySelector('.detail-content').prepend(banner);
      }
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('back').addEventListener('click', () => {
    location.hash = '#/';
  });
}
function renderWeekly(item) {
  applyTheme(seasonDay(item.date));
  shownDate = koreaDate();
  const draft = readState().weeklyDrafts?.[item.week] || { reflection: '', prayerTopic: '' };
  const paragraphs = item.paragraphs.map((text) => `<p>${escapeHtml(text)}</p>`).join('');
  ROOT.innerHTML = `<div class="detail-top"><a class="back-link" href="#/">← 전체 묵상 목록</a><button type="button" class="switch-code detail-switch">닉네임 바꾸기</button><p class="detail-meta">${item.week}주 종합 묵상 · ${escapeHtml(displayDate(item.date))}</p><h1>${escapeHtml(item.title)}</h1></div><div class="detail-content"><p class="weekly-intro">${escapeHtml(item.range)} 동안 읽은 말씀을 함께 돌아봐요. 이 종합 묵상은 27일 완료 기록에 포함되지 않아요.</p><section class="content-card"><h2>마음에 새길 말씀</h2><p class="verse">“${escapeHtml(item.verse)}”</p><p class="reference">${escapeHtml(item.reference)} · 개역개정</p></section><section class="content-card"><h2>한 주를 마무리하는 묵상</h2><div class="weekly-meditation">${paragraphs}</div></section><section class="content-card"><h2>한 주 돌아보기</h2><div class="question"><label for="weekly-reflection" class="weekly-label">① ${escapeHtml(item.question)}</label><p class="help">자유롭게 적어 보세요.</p><textarea id="weekly-reflection" class="reflection-input" maxlength="2000" placeholder="이번 주를 돌아보며 적어 주세요."></textarea></div><div class="question"><label for="weekly-prayer-topic" class="weekly-label">② 나의 기도제목</label><p class="help">${escapeHtml(item.prayerPrompt)}</p><textarea id="weekly-prayer-topic" class="reflection-input" maxlength="2000" placeholder="기도제목을 적어 주세요."></textarea></div></section><section class="content-card prayer-card"><h2>마무리 기도</h2><p class="prayer-text">${escapeHtml(item.prayer)}</p></section><div class="actions"><button type="button" id="weekly-save" class="primary-btn">종합 묵상 기록 저장</button><button type="button" id="weekly-back" class="secondary-btn">전체 목록으로 돌아가기</button></div><p id="weekly-save-note" class="save-note" role="status"></p></div>`;
  const reflectionEl = document.getElementById('weekly-reflection');
  const prayerEl = document.getElementById('weekly-prayer-topic');
  reflectionEl.value = draft.reflection || '';
  prayerEl.value = draft.prayerTopic || '';
  const persist = (immediately = false) => {
    document.getElementById('weekly-save-note').textContent = '저장 중이에요…';
    return saveWeeklyDraft(item, reflectionEl.value, prayerEl.value, immediately);
  };
  reflectionEl.addEventListener('input', () => persist());
  prayerEl.addEventListener('input', () => persist());
  document.getElementById('weekly-save').addEventListener('click', async () => {
    const note = document.getElementById('weekly-save-note');
    if (!reflectionEl.value.trim() && !prayerEl.value.trim()) {
      note.textContent = '한 가지라도 적어 주세요.';
      return;
    }
    const button = document.getElementById('weekly-save');
    button.disabled = true;
    try {
      await persist(true);
      note.textContent = '종합 묵상이 암호화되어 저장되었어요.';
    } catch (error) {
      note.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('weekly-back').addEventListener('click', () => {
    location.hash = '#/';
  });
}
function render() {
  if (!days.length) return;
  renderProfiles();
  if (!authenticated) {
    renderLogin();
    return;
  }
  const day = routeDay();
  const week = routeWeek();
  if (day) renderDetail(day);
  else if (week) renderWeekly(week);
  else renderHome();
  window.scrollTo(0, 0);
}
async function init() {
  try {
    const [response, weeklyResponse] = await Promise.all([fetch('/content.json'), fetch('/weekly.json')]);
    if (!response.ok || !weeklyResponse.ok) throw Error('content unavailable');
    days = await response.json();
    weekly = await weeklyResponse.json();
    if (days.length !== 27 || weekly.length !== 4) throw Error('content incomplete');
    const [stateResponse, restoredKey] = await Promise.all([
      fetch('/api/state', { credentials: 'same-origin', cache: 'no-store' }),
      restoreSessionKey(),
      refreshProfiles(),
    ]);
    if (stateResponse.ok && restoredKey) {
      encryptionKey = restoredKey;
      writeState(await decryptState(await stateResponse.json()));
      authenticated = true;
    } else if (stateResponse.ok && !restoredKey) {
      await post('/api/logout').catch(() => {});
    } else if (stateResponse.status !== 401) {
      throw Error('state unavailable');
    }
    render();
  } catch {
    ROOT.innerHTML = '<div class="main-content"><p class="notice">묵상 내용을 불러오지 못했어요. 잠시 후 다시 열어 주세요.</p></div>';
  }
}
ROOT.addEventListener('click', async (event) => {
  if (event.target.closest('.delete-profile')) {
    const nickname = readState().nickname || '현재 닉네임';
    if (!confirm(`"${nickname}"의 모든 묵상 기록을 삭제할까요? 삭제 후에는 복구할 수 없어요.`)) return;
    try {
      await post('/api/delete-profile');
      clearSessionKey();
      authenticated = false;
      writeState({ drafts: {}, completed: {}, weeklyDrafts: {} });
      location.hash = '#/';
      await refreshProfiles();
      render();
    } catch {
      alert('기록을 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
    return;
  }
  if (!event.target.closest('.switch-code')) return;
  try {
    await post('/api/logout');
    clearSessionKey();
    authenticated = false;
    writeState({ drafts: {}, completed: {}, weeklyDrafts: {} });
    location.hash = '#/';
    render();
  } catch {
    alert('닉네임을 바꾸지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
});
if (PROFILES_PANEL) {
  PROFILES_PANEL.addEventListener('click', (event) => {
    if (authenticated) return;
    const item = event.target.closest('.profile-item[data-nickname]');
    if (!item) return;
    const input = document.getElementById('login-nickname');
    if (input) {
      input.value = item.dataset.nickname || '';
      document.getElementById('login-password')?.focus();
    }
  });
}
window.addEventListener('hashchange', render);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && shownDate !== koreaDate()) render();
});
setInterval(() => {
  if (shownDate && shownDate !== koreaDate()) render();
}, 60000);
init();
