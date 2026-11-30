import answers from './data/answers.json';

const COOKIE_NAME = 'advent_session';
const DEFAULT_SECRET = 'incheon-young-adult-advent-2026-secret';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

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

function normalizeAnswer(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/[.,!?'"“”‘’]/g, '');
}

function isAnswerCorrect(date, answer) {
  const expected = answers[date];
  if (!expected) return false;
  return normalizeAnswer(answer) === normalizeAnswer(expected);
}

function toHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function encodeNickname(nickname) {
  return toHex(encoder.encode(nickname));
}

function decodeNickname(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return decoder.decode(bytes);
}

async function sha256Hex(value) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(String(value)));
  return toHex(new Uint8Array(hash));
}

async function hmacHex(secret, value) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return toHex(new Uint8Array(sig));
}

function timingSafeEqualHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function signNickname(nickname, secret) {
  const encoded = encodeNickname(nickname);
  const sig = await hmacHex(secret, encoded);
  return `${encoded}.${sig}`;
}

async function verifyToken(token, secret) {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !/^[0-9a-f]+$/i.test(encoded) || !sig) return null;
  const expectedSig = await hmacHex(secret, encoded);
  if (!timingSafeEqualHex(sig, expectedSig)) return null;
  const nickname = decodeNickname(encoded);
  return nickname || null;
}

function parseCookies(request) {
  const header = request.headers.get('Cookie') || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function sanitizeEncryptedBlob(blob) {
  if (!blob || typeof blob !== 'object') return null;
  if (typeof blob.iv !== 'string' || typeof blob.ct !== 'string') return null;
  if (blob.iv.length > 64 || blob.ct.length > 16384) return null;
  return { iv: blob.iv, ct: blob.ct };
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

async function readJsonBody(request) {
  const raw = await request.text();
  if (!raw) return {};
  if (raw.length > 1024 * 64) throw new Error('요청 크기가 너무 큽니다.');
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('잘못된 요청 형식입니다.');
  }
}

function kvKey(nickname) {
  return `user:${encodeNickname(nickname)}`;
}

async function readUser(kv, nickname) {
  const raw = await kv.get(kvKey(nickname));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return {
      nickname,
      authHash: parsed.authHash || null,
      drafts: parsed.drafts || {},
      completed: parsed.completed || {},
      weeklyDrafts: parsed.weeklyDrafts || {},
    };
  } catch {
    return null;
  }
}

async function writeUser(kv, nickname, data) {
  await kv.put(kvKey(nickname), JSON.stringify({ ...data, nickname }));
}

async function listProfiles(kv) {
  const listed = await kv.list({ prefix: 'user:' });
  const items = await Promise.all(
    listed.keys.map(async (k) => {
      try {
        const raw = await kv.get(k.name);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        const nickname = parsed.nickname || decodeNickname(k.name.slice(5));
        const completed = parsed.completed || {};
        const completedCount = Object.values(completed).filter((v) => v === true).length;
        return nickname ? { nickname, completedCount } : null;
      } catch {
        return null;
      }
    })
  );
  return items
    .filter(Boolean)
    .sort((a, b) => b.completedCount - a.completedCount || a.nickname.localeCompare(b.nickname, 'ko'));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const secret = env.SESSION_SECRET || DEFAULT_SECRET;
    const secureFlag = url.protocol === 'https:' ? '; Secure' : '';

    if (pathname === '/health' && request.method === 'GET') {
      return jsonResponse({ ok: true });
    }

    if (pathname.startsWith('/api/')) {
      if (!env.ADVENT_KV) {
        return jsonResponse({ error: 'ADVENT_KV 저장소가 연결되지 않았어요.' }, 500);
      }

      if (pathname === '/api/profiles' && request.method === 'GET') {
        return jsonResponse({ profiles: await listProfiles(env.ADVENT_KV) });
      }

      if (pathname === '/api/login' && request.method === 'POST') {
        try {
          const body = await readJsonBody(request);
          const nickname = String(body.nickname || '').trim();
          const authKey = String(body.authKey || '').trim();
          if (!nickname || nickname.length > 20) {
            return jsonResponse({ error: '닉네임을 1~20자로 입력해 주세요.' }, 400);
          }
          if (!authKey || authKey.length < 16) {
            return jsonResponse({ error: '개인 비밀번호를 입력해 주세요.' }, 400);
          }

          const incomingHash = await sha256Hex(authKey);
          const existing = await readUser(env.ADVENT_KV, nickname);
          if (existing) {
            if (existing.authHash && existing.authHash !== incomingHash) {
              return jsonResponse({ error: '비밀번호가 맞지 않아요.' }, 401);
            }
            if (!existing.authHash) {
              existing.authHash = incomingHash;
              await writeUser(env.ADVENT_KV, nickname, existing);
            }
          } else {
            await writeUser(env.ADVENT_KV, nickname, {
              authHash: incomingHash,
              drafts: {},
              completed: {},
              weeklyDrafts: {},
            });
          }

          const token = encodeURIComponent(await signNickname(nickname, secret));
          return jsonResponse(
            { ok: true },
            200,
            {
              'Set-Cookie': `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=5184000${secureFlag}`,
            }
          );
        } catch (error) {
          return jsonResponse({ error: error.message }, 400);
        }
      }

      if (pathname === '/api/logout' && request.method === 'POST') {
        return jsonResponse(
          { ok: true },
          200,
          {
            'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secureFlag}`,
          }
        );
      }

      const cookies = parseCookies(request);
      const nickname = await verifyToken(cookies[COOKIE_NAME], secret);
      if (!nickname) {
        return jsonResponse({ error: '로그인이 필요해요.' }, 401);
      }

      if (pathname === '/api/delete-profile' && request.method === 'POST') {
        await env.ADVENT_KV.delete(kvKey(nickname));
        return jsonResponse(
          { ok: true },
          200,
          {
            'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secureFlag}`,
          }
        );
      }

      if (pathname === '/api/state' && request.method === 'GET') {
        const data = (await readUser(env.ADVENT_KV, nickname)) || {
          nickname,
          drafts: {},
          completed: {},
          weeklyDrafts: {},
        };
        return jsonResponse({
          nickname: data.nickname,
          drafts: data.drafts || {},
          completed: data.completed || {},
          weeklyDrafts: data.weeklyDrafts || {},
        });
      }

      if (pathname === '/api/draft' && request.method === 'POST') {
        try {
          const { date, encrypted } = await readJsonBody(request);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
            return jsonResponse({ error: '날짜 형식이 올바르지 않아요.' }, 400);
          }
          const blob = sanitizeEncryptedBlob(encrypted);
          if (!blob) {
            return jsonResponse({ error: '암호화된 데이터 형식이 올바르지 않아요.' }, 400);
          }
          const state = (await readUser(env.ADVENT_KV, nickname)) || {
            nickname,
            drafts: {},
            completed: {},
            weeklyDrafts: {},
          };
          state.drafts[date] = blob;
          await writeUser(env.ADVENT_KV, nickname, state);
          return jsonResponse({ ok: true });
        } catch (error) {
          return jsonResponse({ error: error.message }, 400);
        }
      }

      if (pathname === '/api/weekly-draft' && request.method === 'POST') {
        try {
          const { week, encrypted } = await readJsonBody(request);
          const weekNum = Number(week);
          if (![1, 2, 3, 4].includes(weekNum)) {
            return jsonResponse({ error: '주차 정보가 올바르지 않아요.' }, 400);
          }
          const blob = sanitizeEncryptedBlob(encrypted);
          if (!blob) {
            return jsonResponse({ error: '암호화된 데이터 형식이 올바르지 않아요.' }, 400);
          }
          const state = (await readUser(env.ADVENT_KV, nickname)) || {
            nickname,
            drafts: {},
            completed: {},
            weeklyDrafts: {},
          };
          state.weeklyDrafts[weekNum] = blob;
          await writeUser(env.ADVENT_KV, nickname, state);
          return jsonResponse({ ok: true });
        } catch (error) {
          return jsonResponse({ error: error.message }, 400);
        }
      }

      if (pathname === '/api/check' && request.method === 'POST') {
        try {
          const { date, answer = '' } = await readJsonBody(request);
          return jsonResponse({ correct: isAnswerCorrect(date, answer) });
        } catch (error) {
          return jsonResponse({ error: error.message }, 400);
        }
      }

      if (pathname === '/api/complete' && request.method === 'POST') {
        try {
          const { date, answer = '', hasReflection = false, encrypted } = await readJsonBody(request);
          const state = (await readUser(env.ADVENT_KV, nickname)) || {
            nickname,
            drafts: {},
            completed: {},
            weeklyDrafts: {},
          };
          const blob = sanitizeEncryptedBlob(encrypted);
          if (blob) {
            state.drafts[date] = blob;
            await writeUser(env.ADVENT_KV, nickname, state);
          }

          if (date !== koreaDate()) {
            return jsonResponse({ completed: false, reason: 'date' });
          }
          if (!isAnswerCorrect(date, answer)) {
            return jsonResponse({ completed: false, reason: 'answer' });
          }
          if (!hasReflection) {
            return jsonResponse({ completed: false, reason: 'reflection' });
          }

          state.completed[date] = true;
          await writeUser(env.ADVENT_KV, nickname, state);
          return jsonResponse({ completed: true });
        } catch (error) {
          return jsonResponse({ error: error.message }, 400);
        }
      }

      return jsonResponse({ error: '요청을 찾을 수 없어요.' }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
