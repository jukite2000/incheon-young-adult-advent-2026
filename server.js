const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const USERS_DIR = path.join(DATA_DIR, 'users');
const ANSWERS_PATH = path.join(DATA_DIR, 'answers.json');
const SESSION_SECRET = process.env.SESSION_SECRET || 'incheon-young-adult-advent-2026-secret';
const COOKIE_NAME = 'advent_session';
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const USE_REDIS = Boolean(UPSTASH_URL && UPSTASH_TOKEN);

if (!USE_REDIS) {
  fs.mkdirSync(USERS_DIR, { recursive: true });
}

async function redisCmd(...args) {
  const res = await fetch(UPSTASH_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${UPSTASH_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`Redis error: ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return data.result;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function loadAnswers() {
  try {
    return JSON.parse(fs.readFileSync(ANSWERS_PATH, 'utf8'));
  } catch {
    return {};
  }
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

function normalizeAnswer(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/[.,!?'"“”‘’]/g, '');
}

function isAnswerCorrect(date, answer) {
  const answers = loadAnswers();
  const expected = answers[date];
  if (!expected) return false;
  return normalizeAnswer(answer) === normalizeAnswer(expected);
}

function encodeNickname(nickname) {
  return Buffer.from(nickname, 'utf8').toString('hex');
}

function decodeNickname(hex) {
  return Buffer.from(hex, 'hex').toString('utf8');
}

function hashAuth(authKey) {
  return crypto.createHash('sha256').update(String(authKey)).digest('hex');
}

function signNickname(nickname) {
  const encoded = encodeNickname(nickname);
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !/^[0-9a-f]+$/i.test(encoded) || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('hex');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;
  const nickname = decodeNickname(encoded);
  return nickname || null;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function getAuthenticatedNickname(req) {
  const cookies = parseCookies(req);
  return verifyToken(cookies[COOKIE_NAME]);
}

function userFilePath(nickname) {
  return path.join(USERS_DIR, `${encodeNickname(nickname)}.json`);
}

async function readUserFile(nickname) {
  if (USE_REDIS) {
    try {
      const raw = await redisCmd('HGET', 'advent:users', encodeNickname(nickname));
      if (!raw) return null;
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
  const filePath = userFilePath(nickname);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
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

async function writeUserFile(nickname, data) {
  const payload = { ...data, nickname };
  if (USE_REDIS) {
    await redisCmd('HSET', 'advent:users', encodeNickname(nickname), JSON.stringify(payload));
    return;
  }
  const filePath = userFilePath(nickname);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

async function deleteUserFile(nickname) {
  if (USE_REDIS) {
    await redisCmd('HDEL', 'advent:users', encodeNickname(nickname));
    return;
  }
  const filePath = userFilePath(nickname);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
}

function publicState(data) {
  return {
    nickname: data.nickname,
    drafts: data.drafts || {},
    completed: data.completed || {},
    weeklyDrafts: data.weeklyDrafts || {},
  };
}

async function listProfiles() {
  try {
    const profiles = [];
    if (USE_REDIS) {
      const entries = (await redisCmd('HGETALL', 'advent:users')) || [];
      for (let i = 0; i < entries.length; i += 2) {
        try {
          const parsed = JSON.parse(entries[i + 1]);
          const nickname = parsed.nickname || decodeNickname(entries[i]);
          const completed = parsed.completed || {};
          const completedCount = Object.values(completed).filter((v) => v === true).length;
          if (nickname) profiles.push({ nickname, completedCount });
        } catch {
          // ignore malformed entry
        }
      }
      return profiles.sort((a, b) => b.completedCount - a.completedCount || a.nickname.localeCompare(b.nickname, 'ko'));
    }
    const files = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
    for (const file of files) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(USERS_DIR, file), 'utf8'));
        const nickname = parsed.nickname || decodeNickname(file.replace(/\.json$/, ''));
        const completed = parsed.completed || {};
        const completedCount = Object.values(completed).filter((v) => v === true).length;
        if (nickname) profiles.push({ nickname, completedCount });
      } catch {
        // ignore malformed profile file
      }
    }
    return profiles.sort((a, b) => b.completedCount - a.completedCount || a.nickname.localeCompare(b.nickname, 'ko'));
  } catch {
    return [];
  }
}

function sanitizeEncryptedBlob(blob) {
  if (!blob || typeof blob !== 'object') return null;
  if (typeof blob.iv !== 'string' || typeof blob.ct !== 'string') return null;
  if (blob.iv.length > 64 || blob.ct.length > 16384) return null;
  return { iv: blob.iv, ct: blob.ct };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 64) {
        reject(new Error('요청 크기가 너무 큽니다.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('잘못된 요청 형식입니다.'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  if (pathname === '/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/profiles' && req.method === 'GET') {
    return sendJson(res, 200, { profiles: await listProfiles() });
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const nickname = String(body.nickname || '').trim();
      const authKey = String(body.authKey || '').trim();
      if (!nickname || nickname.length > 20) {
        return sendJson(res, 400, { error: '닉네임을 1~20자로 입력해 주세요.' });
      }
      if (!authKey || authKey.length < 16) {
        return sendJson(res, 400, { error: '개인 비밀번호를 입력해 주세요.' });
      }

      const incomingHash = hashAuth(authKey);
      const existing = await readUserFile(nickname);
      if (existing) {
        if (existing.authHash && existing.authHash !== incomingHash) {
          return sendJson(res, 401, { error: '비밀번호가 맞지 않아요.' });
        }
        if (!existing.authHash) {
          existing.authHash = incomingHash;
          await writeUserFile(nickname, existing);
        }
      } else {
        await writeUserFile(nickname, {
          authHash: incomingHash,
          drafts: {},
          completed: {},
          weeklyDrafts: {},
        });
      }

      const token = encodeURIComponent(signNickname(nickname));
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=5184000` }
      );
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0` }
    );
  }

  if (pathname.startsWith('/api/')) {
    const nickname = getAuthenticatedNickname(req);
    if (!nickname) {
      return sendJson(res, 401, { error: '로그인이 필요해요.' });
    }

    if (pathname === '/api/delete-profile' && req.method === 'POST') {
      try {
        await deleteUserFile(nickname);
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0` }
        );
      } catch {
        return sendJson(res, 500, { error: '기록을 삭제하지 못했어요.' });
      }
    }

    if (pathname === '/api/state' && req.method === 'GET') {
      const data = (await readUserFile(nickname)) || { nickname, drafts: {}, completed: {}, weeklyDrafts: {} };
      return sendJson(res, 200, publicState(data));
    }

    if (pathname === '/api/draft' && req.method === 'POST') {
      try {
        const { date, encrypted } = await readJsonBody(req);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
          return sendJson(res, 400, { error: '날짜 형식이 올바르지 않아요.' });
        }
        const blob = sanitizeEncryptedBlob(encrypted);
        if (!blob) {
          return sendJson(res, 400, { error: '암호화된 데이터 형식이 올바르지 않아요.' });
        }
        const state = (await readUserFile(nickname)) || { nickname, drafts: {}, completed: {}, weeklyDrafts: {} };
        state.drafts[date] = blob;
        await writeUserFile(nickname, state);
        return sendJson(res, 200, { ok: true });
      } catch (error) {
        return sendJson(res, 400, { error: error.message });
      }
    }

    if (pathname === '/api/weekly-draft' && req.method === 'POST') {
      try {
        const { week, encrypted } = await readJsonBody(req);
        const weekNum = Number(week);
        if (![1, 2, 3, 4].includes(weekNum)) {
          return sendJson(res, 400, { error: '주차 정보가 올바르지 않아요.' });
        }
        const blob = sanitizeEncryptedBlob(encrypted);
        if (!blob) {
          return sendJson(res, 400, { error: '암호화된 데이터 형식이 올바르지 않아요.' });
        }
        const state = (await readUserFile(nickname)) || { nickname, drafts: {}, completed: {}, weeklyDrafts: {} };
        state.weeklyDrafts[weekNum] = blob;
        await writeUserFile(nickname, state);
        return sendJson(res, 200, { ok: true });
      } catch (error) {
        return sendJson(res, 400, { error: error.message });
      }
    }

    if (pathname === '/api/check' && req.method === 'POST') {
      try {
        const { date, answer = '' } = await readJsonBody(req);
        return sendJson(res, 200, { correct: isAnswerCorrect(date, answer) });
      } catch (error) {
        return sendJson(res, 400, { error: error.message });
      }
    }

    if (pathname === '/api/complete' && req.method === 'POST') {
      try {
        const { date, answer = '', hasReflection = false, encrypted } = await readJsonBody(req);
        const state = (await readUserFile(nickname)) || { nickname, drafts: {}, completed: {}, weeklyDrafts: {} };
        const blob = sanitizeEncryptedBlob(encrypted);
        if (blob) {
          state.drafts[date] = blob;
          await writeUserFile(nickname, state);
        }

        if (date !== koreaDate()) {
          return sendJson(res, 200, { completed: false, reason: 'date' });
        }
        if (!isAnswerCorrect(date, answer)) {
          return sendJson(res, 200, { completed: false, reason: 'answer' });
        }
        if (!hasReflection) {
          return sendJson(res, 200, { completed: false, reason: 'reflection' });
        }

        state.completed[date] = true;
        await writeUserFile(nickname, state);
        return sendJson(res, 200, { completed: true });
      } catch (error) {
        return sendJson(res, 400, { error: error.message });
      }
    }

    return sendJson(res, 404, { error: '요청을 찾을 수 없어요.' });
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStatic(req, res, pathname);
  }

  res.writeHead(405);
  res.end('Method Not Allowed');
});

server.listen(PORT, HOST, () => {
  console.log(`2026 인천교회 청년회 대림절 묵상 서버가 http://localhost:${PORT} 에서 실행 중입니다.`);
});
