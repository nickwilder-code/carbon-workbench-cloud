'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');

const PORT = Number(process.env.PORT || 8080);
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const LOCAL_DATA_DIR = path.join(__dirname, 'data');
const LOCAL_STORE_FILE = path.join(LOCAL_DATA_DIR, 'local-store.json');

// ---------------------------------------------------------------------------
// Firebase / Cloud Run detection
// ---------------------------------------------------------------------------
const firebaseWebConfig = {
  apiKey: process.env.FIREBASE_API_KEY || '',
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || '',
  projectId: process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '',
  appId: process.env.FIREBASE_APP_ID || '',
};

const authEnabled = Boolean(
  firebaseWebConfig.apiKey && firebaseWebConfig.authDomain && firebaseWebConfig.projectId
);

const useFirestore =
  process.env.STORAGE_MODE === 'firestore' ||
  (process.env.STORAGE_MODE !== 'local' &&
    Boolean(process.env.K_SERVICE || process.env.FIRESTORE_EMULATOR_HOST));

const OWNER_EMAIL = (process.env.OWNER_EMAIL || '').trim().toLowerCase();

let admin = null;
let firestoreDb = null;

if (useFirestore || authEnabled) {
  try {
    admin = require('firebase-admin');
    if (!admin.apps.length) {
      admin.initializeApp(
        firebaseWebConfig.projectId ? { projectId: firebaseWebConfig.projectId } : undefined
      );
    }
    if (useFirestore) {
      firestoreDb = admin.firestore();
    }
  } catch (err) {
    console.error('[init] firebase-admin 初始化失败，回退本地存储模式:', err.message);
  }
}

const activeStorageMode = firestoreDb ? 'firestore' : 'local';

// ---------------------------------------------------------------------------
// Helpers: Beijing Date & AI-tone Checker (synced from 运营中心/workbench.py)
// ---------------------------------------------------------------------------
function beijingToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function normalizeDate(input) {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }
  return beijingToday();
}

const AI_BLACKLIST = [
  '翻译成人话',
  '更扎心的是',
  '换位想一下',
  '定了一条铁律',
  '本质上',
  '形成闭环',
  '值得一提的是',
  '综上所述',
  '不得不说',
  '底层逻辑',
  '炸裂',
  '颠覆',
  '100 倍',
  '100倍',
  '全网最强',
  '必看',
  '建议收藏',
  '求关注',
  '蹲一下',
];

const AI_STRUCTURE_PATTERNS = [
  { re: /一是[\s\S]{0,160}?二是/, label: '「一是……二是……」分点列举' },
  { re: /真照抄有[两几\d]+处/, label: '「真照抄有两处」式预告分点' },
  { re: /把这句贴进你的\s*Agent/, label: '「把这句贴进你的 Agent」式指令腔' },
  { re: /首先[\s\S]{0,160}?其次/, label: '「首先……其次……」分点列举' },
  {
    re: /第一[，,、:：][\s\S]{0,160}?第二[，,、:：][\s\S]{0,160}?第三[，,、:：]/,
    label: '「第一……第二……第三……」三段说教',
  },
  {
    re: /(^|\n)\s*[1１][.、．][\s\S]{0,200}?\n\s*[2２][.、．][\s\S]{0,200}?\n\s*[3３][.、．]/m,
    label: '1./2./3. 三段整齐清单',
  },
  {
    re: /(三|3)\s*(点|个|条)(原因|建议|关键|要点|方法|原则|误区)/,
    label: '「三点原因/建议」式预告分点',
  },
  { re: /(总结一下|总的来说|归根结底|说到底)/, label: '总结式收尾' },
];

function checkAiTone(text, kind) {
  const body = String(text || '').trim();
  const warnings = [];
  for (const word of AI_BLACKLIST) {
    if (body.includes(word)) warnings.push(`命中高频 AI 词：「${word}」`);
  }
  for (const item of AI_STRUCTURE_PATTERNS) {
    if (item.re.test(body)) warnings.push(`命中 AI 结构腔：${item.label}`);
  }
  const len = body.length;
  if (kind === '短帖' && len > 140) {
    warnings.push(`短帖超出 140 字（当前 ${len} 字）`);
  }
  if (kind === 'Quote' && len > 0 && (len < 80 || len > 150)) {
    warnings.push(`Quote 建议 80–150 字（当前 ${len} 字）`);
  }
  return { length: len, warnings, ok: warnings.length === 0 };
}

function computeBookmarksPer1k(impressions, bookmarks) {
  const imp = Number(impressions);
  const bm = Number(bookmarks);
  if (!Number.isFinite(imp) || imp <= 0 || bookmarks === '' || bookmarks === null || bookmarks === undefined) {
    return null;
  }
  if (!Number.isFinite(bm) || bm < 0) return null;
  return Number(((bm * 1000) / imp).toFixed(2));
}

// ---------------------------------------------------------------------------
// Default seed data (for first-time local or cloud test)
// ---------------------------------------------------------------------------
function createDefaultUserData() {
  const today = beijingToday();
  return {
    exposure: {
      value: 128400,
      date: today,
      target: 500000,
    },
    todos: [
      {
        id: 'seed-todo-1',
        date: today,
        title: '10:30 核对近 90 天已验证首页曝光并更新进度条',
        done: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'seed-todo-2',
        date: today,
        title: '完成 1 条 AI 腔检测通过的短帖草稿并复制发布',
        done: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'seed-todo-3',
        date: today,
        title: '记录 1 条今日实测记录（目标/卡点/改动/结果/局限）',
        done: false,
        createdAt: new Date().toISOString(),
      },
    ],
    notes: [
      {
        id: 'seed-note-1',
        date: today,
        goal: '验证碳基工作台云端轻量化版上 Cloud Run 后的跨设备同步',
        blocker: '本地版强依赖桌面文件和本机 CLI，无法直接原样部署',
        change: '拆分出待办、实测记录、草稿 AI 腔检测、单帖复盘与 FxTwitter 抓帖，接入 Firestore 与 Google 登录',
        result: '本地与云端双存储模式跑通，刷新页面后数据保持一致',
        limit: '本机 Codex/Claude CLI 调度仍保留在 Mac 本地版中运行',
        createdAt: new Date().toISOString(),
      },
    ],
    drafts: [
      {
        id: 'seed-draft-1',
        date: today,
        title: '云端工作台测试短帖',
        kind: '短帖',
        status: '待审核',
        content:
          '把本地工作台拆了一个轻量化 Web 版发到 Cloud Run 做测试。桌面扫描和本地 CLI 继续留 Mac，手机上只保留待办、草稿查 AI 腔和 24h/72h 复盘录入。数据走 Firestore，换台设备刷新也在，这才算真正跑通上线。',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    metrics: [
      {
        id: 'seed-metric-1',
        date: today,
        postType: '原创主帖',
        format: '短帖',
        window: '24h',
        title: '示例：Antigravity Apps 云端部署实测',
        url: '',
        impressions: 4200,
        bookmarks: 41,
        bookmarksPer1k: 9.76,
        pulse: true,
        createdAt: new Date().toISOString(),
      },
    ],
    briefs: {
      [today]: {
        date: today,
        action: '明天继续用具体实测截图 + 100 字以内口语短句，不写分点说教。',
        note: '高千展收藏（>8）的帖子普遍有明确可复现的操作步骤。',
        extraLinks: [],
        updatedAt: new Date().toISOString(),
      },
    },
    intel: [],
  };
}

// ---------------------------------------------------------------------------
// Storage Abstraction (Local JSON file OR Cloud Firestore)
// ---------------------------------------------------------------------------
function readLocalAll() {
  try {
    if (!fs.existsSync(LOCAL_STORE_FILE)) return {};
    return JSON.parse(fs.readFileSync(LOCAL_STORE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeLocalAll(obj) {
  fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
  const tmp = `${LOCAL_STORE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, LOCAL_STORE_FILE);
}

async function getUserData(uid) {
  if (firestoreDb) {
    const ref = firestoreDb.collection('users').doc(uid).collection('workbench').doc('state');
    const snap = await ref.get();
    if (!snap.exists) {
      const seeded = createDefaultUserData();
      await ref.set(seeded);
      return seeded;
    }
    return snap.data();
  }
  const all = readLocalAll();
  if (!all[uid]) {
    all[uid] = createDefaultUserData();
    writeLocalAll(all);
  }
  return all[uid];
}

async function saveUserData(uid, data) {
  if (firestoreDb) {
    const ref = firestoreDb.collection('users').doc(uid).collection('workbench').doc('state');
    await ref.set(data);
    return;
  }
  const all = readLocalAll();
  all[uid] = data;
  writeLocalAll(all);
}

// ---------------------------------------------------------------------------
// Auth Middleware
// ---------------------------------------------------------------------------
async function requireAuth(req, res, next) {
  if (!authEnabled) {
    req.user = {
      uid: 'local-preview',
      email: 'local@preview',
      name: '本地预览模式',
    };
    return next();
  }
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ error: '请先使用 Google 账号登录' });
  }
  try {
    const decoded = await admin.auth().verifyIdToken(match[1]);
    const email = (decoded.email || '').toLowerCase();
    if (OWNER_EMAIL && email !== OWNER_EMAIL) {
      return res.status(403).json({ error: '当前账号无权访问此工作台（已锁定为所有者专用）' });
    }
    req.user = {
      uid: decoded.uid,
      email: decoded.email || '',
      name: decoded.name || decoded.email || 'Google 用户',
      picture: decoded.picture || '',
    };
    return next();
  } catch (err) {
    return res.status(401).json({ error: '登录态已失效，请重新登录', detail: err.message });
  }
}

// ---------------------------------------------------------------------------
// Express App
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(PUBLIC_DIR));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'carbon-workbench-cloud',
    storageMode: activeStorageMode,
    authEnabled,
    ownerLocked: Boolean(OWNER_EMAIL),
    beijingToday: beijingToday(),
  });
});

app.get('/api/config', (_req, res) => {
  res.json({
    authEnabled,
    storageMode: activeStorageMode,
    ownerLocked: Boolean(OWNER_EMAIL),
    beijingToday: beijingToday(),
    firebaseConfig: authEnabled ? firebaseWebConfig : null,
  });
});

app.get('/api/state', requireAuth, async (req, res) => {
  try {
    const date = normalizeDate(req.query.date);
    const data = await getUserData(req.user.uid);
    const draftsWithCheck = (data.drafts || []).map((d) => ({
      ...d,
      tone: checkAiTone(d.content, d.kind),
    }));
    res.json({
      date,
      user: req.user,
      storageMode: activeStorageMode,
      exposure: data.exposure || { value: 0, date, target: 500000 },
      todos: (data.todos || []).filter((t) => t.date === date),
      notes: (data.notes || []).filter((n) => n.date === date),
      drafts: draftsWithCheck,
      metrics: data.metrics || [],
      brief: (data.briefs && data.briefs[date]) || {
        date,
        action: '',
        note: '',
        extraLinks: [],
      },
      intel: data.intel || [],
    });
  } catch (err) {
    res.status(500).json({ error: '读取工作台数据失败', detail: err.message });
  }
});

// --- Exposure KPI ---
app.put('/api/exposure', requireAuth, async (req, res) => {
  try {
    const value = Math.max(0, Math.round(Number(req.body.value) || 0));
    const date = normalizeDate(req.body.date);
    const data = await getUserData(req.user.uid);
    data.exposure = { value, date, target: 500000 };
    await saveUserData(req.user.uid, data);
    res.json({ ok: true, exposure: data.exposure });
  } catch (err) {
    res.status(500).json({ error: '更新曝光失败', detail: err.message });
  }
});

// --- Todos ---
app.post('/api/todos', requireAuth, async (req, res) => {
  try {
    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ error: '待办内容不能为空' });
    const date = normalizeDate(req.body.date);
    const data = await getUserData(req.user.uid);
    const todo = {
      id: crypto.randomUUID(),
      date,
      title,
      done: false,
      createdAt: new Date().toISOString(),
    };
    data.todos = [todo, ...(data.todos || [])];
    await saveUserData(req.user.uid, data);
    res.status(201).json({ ok: true, todo });
  } catch (err) {
    res.status(500).json({ error: '创建待办失败', detail: err.message });
  }
});

app.patch('/api/todos/:id', requireAuth, async (req, res) => {
  try {
    const data = await getUserData(req.user.uid);
    const todo = (data.todos || []).find((t) => t.id === req.params.id);
    if (!todo) return res.status(404).json({ error: '未找到该待办' });
    if (typeof req.body.done === 'boolean') todo.done = req.body.done;
    if (typeof req.body.title === 'string' && req.body.title.trim()) {
      todo.title = req.body.title.trim();
    }
    await saveUserData(req.user.uid, data);
    res.json({ ok: true, todo });
  } catch (err) {
    res.status(500).json({ error: '更新待办失败', detail: err.message });
  }
});

app.delete('/api/todos/:id', requireAuth, async (req, res) => {
  try {
    const data = await getUserData(req.user.uid);
    data.todos = (data.todos || []).filter((t) => t.id !== req.params.id);
    await saveUserData(req.user.uid, data);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: '删除待办失败', detail: err.message });
  }
});

// --- Field Notes (今日实测记录 5 要素) ---
app.post('/api/notes', requireAuth, async (req, res) => {
  try {
    const date = normalizeDate(req.body.date);
    const fields = ['goal', 'blocker', 'change', 'result', 'limit'];
    const note = { id: crypto.randomUUID(), date, createdAt: new Date().toISOString() };
    for (const f of fields) note[f] = String(req.body[f] || '').trim();
    if (!note.goal && !note.result) {
      return res.status(400).json({ error: '请至少填写「目标」或「结果」' });
    }
    const data = await getUserData(req.user.uid);
    const duplicate = (data.notes || []).some(
      (n) => n.date === date && fields.every((f) => (n[f] || '') === note[f])
    );
    if (duplicate) {
      return res.status(409).json({ error: '当天已存在完全相同的实测记录，已自动去重' });
    }
    data.notes = [note, ...(data.notes || [])];
    await saveUserData(req.user.uid, data);
    res.status(201).json({ ok: true, note });
  } catch (err) {
    res.status(500).json({ error: '保存实测记录失败', detail: err.message });
  }
});

app.delete('/api/notes/:id', requireAuth, async (req, res) => {
  try {
    const data = await getUserData(req.user.uid);
    data.notes = (data.notes || []).filter((n) => n.id !== req.params.id);
    await saveUserData(req.user.uid, data);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: '删除实测记录失败', detail: err.message });
  }
});

// --- Drafts & AI Tone Check ---
app.post('/api/drafts', requireAuth, async (req, res) => {
  try {
    const title = String(req.body.title || '').trim() || '未命名草稿';
    const content = String(req.body.content || '').trim();
    if (!content) return res.status(400).json({ error: '正文不能为空' });
    const kind = ['短帖', 'Quote', '长推', '长文'].includes(req.body.kind)
      ? req.body.kind
      : '短帖';
    const status = ['待审核', '已定稿', '已发布'].includes(req.body.status)
      ? req.body.status
      : '待审核';
    const date = normalizeDate(req.body.date);
    const now = new Date().toISOString();
    const draft = {
      id: crypto.randomUUID(),
      date,
      title,
      kind,
      status,
      content,
      createdAt: now,
      updatedAt: now,
    };
    const data = await getUserData(req.user.uid);
    data.drafts = [draft, ...(data.drafts || [])];
    await saveUserData(req.user.uid, data);
    res.status(201).json({ ok: true, draft: { ...draft, tone: checkAiTone(content, kind) } });
  } catch (err) {
    res.status(500).json({ error: '保存草稿失败', detail: err.message });
  }
});

app.patch('/api/drafts/:id', requireAuth, async (req, res) => {
  try {
    const data = await getUserData(req.user.uid);
    const draft = (data.drafts || []).find((d) => d.id === req.params.id);
    if (!draft) return res.status(404).json({ error: '未找到该草稿' });
    if (typeof req.body.title === 'string') draft.title = req.body.title.trim() || draft.title;
    if (typeof req.body.content === 'string') draft.content = req.body.content.trim();
    if (['短帖', 'Quote', '长推', '长文'].includes(req.body.kind)) draft.kind = req.body.kind;
    if (['待审核', '已定稿', '已发布'].includes(req.body.status)) draft.status = req.body.status;
    draft.updatedAt = new Date().toISOString();
    await saveUserData(req.user.uid, data);
    res.json({ ok: true, draft: { ...draft, tone: checkAiTone(draft.content, draft.kind) } });
  } catch (err) {
    res.status(500).json({ error: '更新草稿失败', detail: err.message });
  }
});

app.delete('/api/drafts/:id', requireAuth, async (req, res) => {
  try {
    const data = await getUserData(req.user.uid);
    data.drafts = (data.drafts || []).filter((d) => d.id !== req.params.id);
    await saveUserData(req.user.uid, data);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: '删除草稿失败', detail: err.message });
  }
});

// --- Post Metrics (单帖 24h / 72h 复盘数据) ---
app.post('/api/metrics', requireAuth, async (req, res) => {
  try {
    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ error: '请填写帖子主题或摘要' });
    const date = normalizeDate(req.body.date);
    const postType = req.body.postType === '回复' ? '回复' : '原创主帖';
    const format = ['短帖', '长推', 'Quote', '长文', '论文落地', '卡片'].includes(req.body.format)
      ? req.body.format
      : '短帖';
    const windowLabel = req.body.window === '72h' ? '72h' : '24h';
    const impressions = req.body.impressions === '' ? null : Number(req.body.impressions);
    const bookmarks = req.body.bookmarks === '' ? null : Number(req.body.bookmarks);
    const bookmarksPer1k = computeBookmarksPer1k(impressions, bookmarks);
    const pulse = Boolean(
      postType === '原创主帖' && windowLabel === '24h' && bookmarksPer1k !== null && bookmarksPer1k > 8
    );

    const item = {
      id: crypto.randomUUID(),
      date,
      postType,
      format,
      window: windowLabel,
      title,
      url: String(req.body.url || '').trim(),
      impressions: Number.isFinite(impressions) ? impressions : null,
      bookmarks: Number.isFinite(bookmarks) ? bookmarks : null,
      bookmarksPer1k,
      pulse,
      createdAt: new Date().toISOString(),
    };
    const data = await getUserData(req.user.uid);
    data.metrics = [item, ...(data.metrics || [])];
    await saveUserData(req.user.uid, data);
    res.status(201).json({ ok: true, metric: item });
  } catch (err) {
    res.status(500).json({ error: '保存单帖数据失败', detail: err.message });
  }
});

app.delete('/api/metrics/:id', requireAuth, async (req, res) => {
  try {
    const data = await getUserData(req.user.uid);
    data.metrics = (data.metrics || []).filter((m) => m.id !== req.params.id);
    await saveUserData(req.user.uid, data);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: '删除单帖数据失败', detail: err.message });
  }
});

// --- Daily Brief (每日复盘：明天改什么 + 补充原帖链接) ---
app.put('/api/brief', requireAuth, async (req, res) => {
  try {
    const date = normalizeDate(req.body.date);
    const data = await getUserData(req.user.uid);
    data.briefs = data.briefs || {};
    const existing = data.briefs[date] || { date, action: '', note: '', extraLinks: [] };
    const next = {
      date,
      action: typeof req.body.action === 'string' ? req.body.action.trim() : existing.action,
      note: typeof req.body.note === 'string' ? req.body.note.trim() : existing.note,
      extraLinks: Array.isArray(req.body.extraLinks)
        ? req.body.extraLinks.map((x) => String(x).trim()).filter(Boolean)
        : existing.extraLinks || [],
      updatedAt: new Date().toISOString(),
    };
    data.briefs[date] = next;
    await saveUserData(req.user.uid, data);
    res.json({ ok: true, brief: next });
  } catch (err) {
    res.status(500).json({ error: '保存复盘失败', detail: err.message });
  }
});

// --- Read-only FxTwitter Fetch & Intel Archive ---
function parseTweetUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (!['x.com', 'twitter.com', 'mobile.twitter.com', 'fxtwitter.com'].includes(host)) {
      return null;
    }
    const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/);
    if (!m) return null;
    return { screenName: m[1], tweetId: m[2] };
  } catch {
    return null;
  }
}

app.post('/api/intel/fetch', requireAuth, async (req, res) => {
  const parsed = parseTweetUrl(req.body.url);
  if (!parsed) {
    return res.status(400).json({ error: '请粘贴有效的 X / Twitter 帖子链接（含 /status/数字）' });
  }
  const apiUrl = `https://api.fxtwitter.com/${encodeURIComponent(parsed.screenName)}/status/${encodeURIComponent(parsed.tweetId)}`;
  try {
    const resp = await fetch(apiUrl, {
      headers: { 'User-Agent': 'CarbonWorkbenchCloud/1.0 (+read-only)' },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      return res.status(502).json({ error: `FxTwitter 上游返回 ${resp.status}，请稍后重试或确认原帖公开` });
    }
    const payload = await resp.json();
    const tw = payload && payload.tweet;
    if (!tw) {
      return res.status(404).json({ error: '未解析到推文内容' });
    }
    res.json({
      ok: true,
      item: {
        tweetId: tw.id || parsed.tweetId,
        author: tw.author?.name || parsed.screenName,
        handle: `@${tw.author?.screen_name || parsed.screenName}`,
        url: tw.url || `https://x.com/${parsed.screenName}/status/${parsed.tweetId}`,
        text: tw.text || '',
        likes: tw.likes ?? 0,
        retweets: tw.retweets ?? 0,
        replies: tw.replies ?? 0,
        views: tw.views ?? 0,
        bookmarks: tw.bookmarks ?? 0,
        createdAt: tw.created_at || '',
      },
    });
  } catch (err) {
    res.status(502).json({ error: '抓取失败（网络超时或上游不可达）', detail: err.message });
  }
});

app.post('/api/intel', requireAuth, async (req, res) => {
  try {
    const text = String(req.body.text || '').trim();
    if (!text) return res.status(400).json({ error: '情报正文不能为空' });
    const entry = {
      id: crypto.randomUUID(),
      date: normalizeDate(req.body.date),
      author: String(req.body.author || '').trim() || '外部线索',
      handle: String(req.body.handle || '').trim(),
      url: String(req.body.url || '').trim(),
      text,
      views: Number(req.body.views) || 0,
      likes: Number(req.body.likes) || 0,
      bookmarks: Number(req.body.bookmarks) || 0,
      note: String(req.body.note || '').trim(),
      createdAt: new Date().toISOString(),
    };
    const data = await getUserData(req.user.uid);
    data.intel = [entry, ...(data.intel || [])];
    await saveUserData(req.user.uid, data);
    res.status(201).json({ ok: true, entry });
  } catch (err) {
    res.status(500).json({ error: '归档情报失败', detail: err.message });
  }
});

app.delete('/api/intel/:id', requireAuth, async (req, res) => {
  try {
    const data = await getUserData(req.user.uid);
    data.intel = (data.intel || []).filter((i) => i.id !== req.params.id);
    await saveUserData(req.user.uid, data);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: '删除情报失败', detail: err.message });
  }
});

// Fallback to SPA index.html
app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(
      `碳基工作台（云端轻量化版）已启动: http://${HOST}:${PORT} | 存储=${activeStorageMode} | Google登录=${authEnabled ? '已启用' : '本地预览免登录'}`
    );
  });
}

module.exports = { app, checkAiTone, computeBookmarksPer1k, parseTweetUrl };
