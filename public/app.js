'use strict';

const TAB_TITLES = {
  today: '今日待办与实测',
  drafts: '推文草稿与 AI 腔',
  review: '每日复盘与数据',
  intel: '情报抓帖 (FxTwitter)',
};

const AI_BLACKLIST = [
  '翻译成人话', '更扎心的是', '换位想一下', '定了一条铁律', '本质上',
  '形成闭环', '值得一提的是', '综上所述', '不得不说', '底层逻辑',
  '炸裂', '颠覆', '100 倍', '100倍', '全网最强', '必看', '建议收藏', '求关注', '蹲一下',
];

const AI_STRUCTURE_PATTERNS = [
  { re: /一是[\s\S]{0,160}?二是/, label: '「一是……二是……」分点列举' },
  { re: /真照抄有[两几\d]+处/, label: '「真照抄有两处」式预告分点' },
  { re: /把这句贴进你的\s*Agent/, label: '「把这句贴进你的 Agent」式指令腔' },
  { re: /首先[\s\S]{0,160}?其次/, label: '「首先……其次……」分点列举' },
  { re: /第一[，,、:：][\s\S]{0,160}?第二[，,、:：][\s\S]{0,160}?第三[，,、:：]/, label: '「第一……第二……第三……」三段说教' },
  { re: /(^|\n)\s*[1１][.、．][\s\S]{0,200}?\n\s*[2２][.、．][\s\S]{0,200}?\n\s*[3３][.、．]/m, label: '1./2./3. 三段整齐清单' },
  { re: /(三|3)\s*(点|个|条)(原因|建议|关键|要点|方法|原则|误区)/, label: '「三点原因/建议」式预告分点' },
  { re: /(总结一下|总的来说|归根结底|说到底)/, label: '总结式收尾' },
];

const state = {
  config: null,
  currentTab: 'today',
  selectedDate: '',
  data: null,
  idToken: null,
  firebaseAuth: null,
  fetchedIntel: null,
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2400);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function lintText(text, kind) {
  const body = String(text || '').trim();
  const warnings = [];
  for (const w of AI_BLACKLIST) {
    if (body.includes(w)) warnings.push(`命中高频 AI 词：「${w}」`);
  }
  for (const p of AI_STRUCTURE_PATTERNS) {
    if (p.re.test(body)) warnings.push(`命中 AI 结构腔：${p.label}`);
  }
  if (kind === '短帖' && body.length > 140) warnings.push(`短帖超出 140 字（当前 ${body.length} 字）`);
  if (kind === 'Quote' && body.length > 0 && (body.length < 80 || body.length > 150)) {
    warnings.push(`Quote 建议 80–150 字（当前 ${body.length} 字）`);
  }
  return { length: body.length, warnings };
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.firebaseAuth && state.firebaseAuth.currentUser) {
    state.idToken = await state.firebaseAuth.currentUser.getIdToken();
  }
  if (state.idToken) {
    headers.Authorization = `Bearer ${state.idToken}`;
  }
  const resp = await fetch(url, { ...options, headers });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(json.error || `请求失败 (${resp.status})`);
  }
  return json;
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
function applyTheme(mode) {
  const dark = mode === 'dark';
  document.documentElement.classList.toggle('dark', dark);
  $('theme-dark').classList.toggle('active', dark);
  $('theme-light').classList.toggle('active', !dark);
  localStorage.setItem('carbon-cloud-theme', mode);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function renderAll() {
  const d = state.data;
  if (!d) return;

  $('date-eyebrow').textContent = `${d.date}   /   北京时间`;
  $('date-picker').value = d.date;
  $('page-title').textContent = TAB_TITLES[state.currentTab];

  // Exposure KPI
  const exp = d.exposure || { value: 0, date: d.date, target: 500000 };
  const pct = Math.min(100, Math.max(0, (exp.value / (exp.target || 500000)) * 100));
  $('kpi-value').textContent = `≈ ${Number(exp.value || 0).toLocaleString()}`;
  $('kpi-bar').style.width = `${pct.toFixed(1)}%`;
  $('kpi-meta').textContent = `目标 ${(exp.target || 500000).toLocaleString()} · ${exp.date || d.date}`;

  // Storage & User badge
  const isFs = d.storageMode === 'firestore';
  $('status-storage').textContent = isFs ? 'Cloud Firestore 已连接' : '本地 JSON 预览存储';
  $('mobile-mode-pill').textContent = isFs ? 'Cloud' : '本地';
  $('user-label').textContent = d.user?.email && d.user.email !== 'local@preview'
    ? d.user.email
    : '本地预览模式';

  renderTodos(d.todos || []);
  renderNotes(d.notes || []);
  renderDrafts(d.drafts || []);
  renderBrief(d.brief || {});
  renderMetrics(d.metrics || []);
  renderIntel(d.intel || []);
}

function renderTodos(todos) {
  const doneCount = todos.filter((t) => t.done).length;
  $('todo-count').textContent = `${doneCount} / ${todos.length}`;
  const wrap = $('todo-list');
  if (!todos.length) {
    wrap.innerHTML = '<p class="muted">当天还没有待办，在上方输入一条开始吧。</p>';
    return;
  }
  wrap.innerHTML = todos
    .map(
      (t) => `
      <div class="todo-item ${t.done ? 'done' : ''}">
        <input type="checkbox" ${t.done ? 'checked' : ''} data-toggle-todo="${t.id}" />
        <div class="todo-text">${escapeHtml(t.title)}</div>
        <button class="btn btn-sm btn-danger" data-del-todo="${t.id}">删除</button>
      </div>`
    )
    .join('');
}

function renderNotes(notes) {
  $('note-count').textContent = `${notes.length} 条`;
  const wrap = $('note-list');
  if (!notes.length) {
    wrap.innerHTML = '<p class="muted">当天还没有实测记录。</p>';
    return;
  }
  wrap.innerHTML = notes
    .map(
      (n) => `
      <div class="entry-card">
        <div class="row-wrap" style="justify-content:space-between;margin-bottom:6px;">
          <span class="badge badge-teal">${escapeHtml(n.date)}</span>
          <button class="btn btn-sm btn-danger" data-del-note="${n.id}">删除</button>
        </div>
        ${n.goal ? `<div><strong>目标：</strong>${escapeHtml(n.goal)}</div>` : ''}
        ${n.blocker ? `<div><strong>卡点：</strong>${escapeHtml(n.blocker)}</div>` : ''}
        ${n.change ? `<div><strong>改动：</strong>${escapeHtml(n.change)}</div>` : ''}
        ${n.result ? `<div><strong>结果：</strong>${escapeHtml(n.result)}</div>` : ''}
        ${n.limit ? `<div><strong>局限：</strong>${escapeHtml(n.limit)}</div>` : ''}
      </div>`
    )
    .join('');
}

function renderDrafts(drafts) {
  $('draft-count').textContent = `${drafts.length} 条`;
  const wrap = $('draft-list');
  if (!drafts.length) {
    wrap.innerHTML = '<p class="muted">草稿箱为空。</p>';
    return;
  }
  wrap.innerHTML = drafts
    .map((d) => {
      const tone = d.tone || lintText(d.content, d.kind);
      const toneBadge =
        tone.warnings.length === 0
          ? `<span class="badge badge-teal">AI 腔通过 · ${tone.length} 字</span>`
          : `<span class="badge badge-red">${tone.warnings.length} 条警示 · ${tone.length} 字</span>`;
      const warnHtml = tone.warnings.length
        ? `<ul class="tone-list">${tone.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
        : '';
      return `
      <div class="entry-card">
        <div class="row-wrap" style="justify-content:space-between;">
          <div class="row-wrap">
            <strong>${escapeHtml(d.title)}</strong>
            <span class="badge">${escapeHtml(d.kind)}</span>
            <span class="badge badge-amber">${escapeHtml(d.status)}</span>
            ${toneBadge}
          </div>
          <div class="row-wrap">
            <button class="btn btn-sm" data-copy-draft="${d.id}">一键复制</button>
            <select class="btn btn-sm" style="width:auto;" data-status-draft="${d.id}">
              <option value="待审核" ${d.status === '待审核' ? 'selected' : ''}>待审核</option>
              <option value="已定稿" ${d.status === '已定稿' ? 'selected' : ''}>已定稿</option>
              <option value="已发布" ${d.status === '已发布' ? 'selected' : ''}>已发布</option>
            </select>
            <button class="btn btn-sm btn-danger" data-del-draft="${d.id}">删除</button>
          </div>
        </div>
        <div class="entry-body">${escapeHtml(d.content)}</div>
        ${warnHtml}
      </div>`;
    })
    .join('');
}

function renderBrief(brief) {
  $('brief-action').value = brief.action || '';
  $('brief-note').value = brief.note || '';
  $('brief-links').value = (brief.extraLinks || []).join('\n');
}

function renderMetrics(metrics) {
  const tbody = $('metric-tbody');
  if (!metrics.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">暂无单帖数据记录</td></tr>';
    return;
  }
  tbody.innerHTML = metrics
    .map((m) => {
      const rate = m.bookmarksPer1k === null || m.bookmarksPer1k === undefined ? '—' : m.bookmarksPer1k;
      const pulseBadge = m.pulse ? ' <span class="badge badge-teal">脉冲 &gt;8</span>' : '';
      const titleHtml = m.url
        ? `<a href="${escapeHtml(m.url)}" target="_blank" rel="noreferrer">${escapeHtml(m.title)}</a>`
        : escapeHtml(m.title);
      return `
      <tr>
        <td class="mono">${escapeHtml(m.date)}</td>
        <td>${titleHtml}</td>
        <td>${escapeHtml(m.postType)} · ${escapeHtml(m.format)}</td>
        <td><span class="badge">${escapeHtml(m.window)}</span></td>
        <td class="mono">${m.impressions ?? '—'}</td>
        <td class="mono">${m.bookmarks ?? '—'}</td>
        <td class="mono">${rate}${pulseBadge}</td>
        <td><button class="btn btn-sm btn-danger" data-del-metric="${m.id}">删</button></td>
      </tr>`;
    })
    .join('');
}

function renderIntel(intel) {
  $('intel-count').textContent = `${intel.length} 条`;
  const wrap = $('intel-list');
  if (!intel.length) {
    wrap.innerHTML = '<p class="muted">还没有归档的情报。在上方粘贴 X 帖子链接即可抓取。</p>';
    return;
  }
  wrap.innerHTML = intel
    .map(
      (i) => `
      <div class="entry-card">
        <div class="row-wrap" style="justify-content:space-between;">
          <div>
            <strong>${escapeHtml(i.author)}</strong>
            <span class="muted mono">${escapeHtml(i.handle)}</span>
            <span class="badge mono">${escapeHtml(i.date)}</span>
          </div>
          <div class="row-wrap">
            ${i.url ? `<a class="btn btn-sm" href="${escapeHtml(i.url)}" target="_blank" rel="noreferrer">原帖</a>` : ''}
            <button class="btn btn-sm btn-danger" data-del-intel="${i.id}">删除</button>
          </div>
        </div>
        <div class="entry-body">${escapeHtml(i.text)}</div>
        ${i.note ? `<div class="muted" style="font-size:12.5px;">备注：${escapeHtml(i.note)}</div>` : ''}
      </div>`
    )
    .join('');
}

function updateLiveDraftLint() {
  const text = $('draft-content').value;
  const kind = $('draft-kind').value;
  const res = lintText(text, kind);
  $('draft-char-count').textContent = `${res.length} 字`;
  const box = $('draft-live-lint');
  if (!text.trim()) {
    box.innerHTML = '';
    return;
  }
  if (!res.warnings.length) {
    box.innerHTML = '<span class="badge badge-teal">✓ AI 腔与字数检测通过</span>';
  } else {
    box.innerHTML = `<ul class="tone-list">${res.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`;
  }
}

// ---------------------------------------------------------------------------
// Data Loading & Events
// ---------------------------------------------------------------------------
async function refreshState() {
  const q = state.selectedDate ? `?date=${encodeURIComponent(state.selectedDate)}` : '';
  state.data = await api(`/api/state${q}`);
  state.selectedDate = state.data.date;
  renderAll();
}

function switchTab(tab) {
  state.currentTab = tab;
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('hidden', p.id !== `tab-${tab}`);
  });
  $('page-title').textContent = TAB_TITLES[tab];
  $('sidebar').classList.remove('open');
}

function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btn-menu').addEventListener('click', () => $('sidebar').classList.toggle('open'));
  $('theme-light').addEventListener('click', () => applyTheme('light'));
  $('theme-dark').addEventListener('click', () => applyTheme('dark'));

  $('date-picker').addEventListener('change', async (e) => {
    state.selectedDate = e.target.value;
    await refreshState();
  });
  $('btn-today').addEventListener('click', async () => {
    state.selectedDate = state.config.beijingToday;
    await refreshState();
  });
  $('btn-refresh').addEventListener('click', async () => {
    await refreshState();
    showToast('已从后端同步最新数据');
  });

  // Exposure update
  $('btn-edit-exposure').addEventListener('click', async () => {
    const cur = state.data?.exposure?.value ?? 0;
    const raw = window.prompt('输入最新的近 90 天已验证首页曝光数值（整数）：', String(cur));
    if (raw === null) return;
    const val = Number(raw.replace(/,/g, '').trim());
    if (!Number.isFinite(val) || val < 0) return showToast('请输入有效数字');
    await api('/api/exposure', {
      method: 'PUT',
      body: JSON.stringify({ value: val, date: state.selectedDate }),
    });
    await refreshState();
    showToast('曝光进度已更新');
  });

  // Todos
  $('form-todo').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('todo-input').value.trim();
    if (!title) return;
    await api('/api/todos', {
      method: 'POST',
      body: JSON.stringify({ title, date: state.selectedDate }),
    });
    $('todo-input').value = '';
    await refreshState();
    showToast('待办已保存');
  });

  $('todo-list').addEventListener('change', async (e) => {
    const id = e.target.dataset.toggleTodo;
    if (!id) return;
    await api(`/api/todos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ done: e.target.checked }),
    });
    await refreshState();
  });

  $('todo-list').addEventListener('click', async (e) => {
    const id = e.target.dataset.delTodo;
    if (!id) return;
    await api(`/api/todos/${id}`, { method: 'DELETE' });
    await refreshState();
  });

  // Notes
  $('form-note').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/notes', {
        method: 'POST',
        body: JSON.stringify({
          date: state.selectedDate,
          goal: $('note-goal').value,
          blocker: $('note-blocker').value,
          change: $('note-change').value,
          result: $('note-result').value,
          limit: $('note-limit').value,
        }),
      });
      e.target.reset();
      await refreshState();
      showToast('实测记录已保存');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('note-list').addEventListener('click', async (e) => {
    const id = e.target.dataset.delNote;
    if (!id) return;
    await api(`/api/notes/${id}`, { method: 'DELETE' });
    await refreshState();
  });

  // Drafts
  $('draft-content').addEventListener('input', updateLiveDraftLint);
  $('draft-kind').addEventListener('change', updateLiveDraftLint);

  $('form-draft').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/drafts', {
        method: 'POST',
        body: JSON.stringify({
          date: state.selectedDate,
          title: $('draft-title').value,
          kind: $('draft-kind').value,
          status: $('draft-status').value,
          content: $('draft-content').value,
        }),
      });
      $('draft-title').value = '';
      $('draft-content').value = '';
      updateLiveDraftLint();
      await refreshState();
      showToast('草稿已保存');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('draft-list').addEventListener('click', async (e) => {
    const copyId = e.target.dataset.copyDraft;
    if (copyId) {
      const draft = (state.data?.drafts || []).find((x) => x.id === copyId);
      if (draft) {
        await navigator.clipboard.writeText(draft.content);
        showToast('已复制正文到剪贴板');
      }
      return;
    }
    const delId = e.target.dataset.delDraft;
    if (delId) {
      await api(`/api/drafts/${delId}`, { method: 'DELETE' });
      await refreshState();
    }
  });

  $('draft-list').addEventListener('change', async (e) => {
    const id = e.target.dataset.statusDraft;
    if (!id) return;
    await api(`/api/drafts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: e.target.value }),
    });
    await refreshState();
    showToast('草稿状态已更新');
  });

  // Brief
  $('form-brief').addEventListener('submit', async (e) => {
    e.preventDefault();
    const extraLinks = $('brief-links')
      .value.split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    await api('/api/brief', {
      method: 'PUT',
      body: JSON.stringify({
        date: state.selectedDate,
        action: $('brief-action').value,
        note: $('brief-note').value,
        extraLinks,
      }),
    });
    await refreshState();
    showToast('今日复盘已保存');
  });

  // Metrics
  $('form-metric').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/metrics', {
        method: 'POST',
        body: JSON.stringify({
          date: state.selectedDate,
          title: $('metric-title').value,
          postType: $('metric-post-type').value,
          format: $('metric-format').value,
          window: $('metric-window').value,
          impressions: $('metric-impressions').value,
          bookmarks: $('metric-bookmarks').value,
          url: $('metric-url').value,
        }),
      });
      e.target.reset();
      await refreshState();
      showToast('单帖数据已记录');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('metric-tbody').addEventListener('click', async (e) => {
    const id = e.target.dataset.delMetric;
    if (!id) return;
    await api(`/api/metrics/${id}`, { method: 'DELETE' });
    await refreshState();
  });

  // Intel
  $('form-intel-fetch').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('btn-intel-fetch');
    btn.disabled = true;
    btn.textContent = '抓取中…';
    try {
      const res = await api('/api/intel/fetch', {
        method: 'POST',
        body: JSON.stringify({ url: $('intel-url').value }),
      });
      state.fetchedIntel = res.item;
      $('preview-author').textContent = res.item.author;
      $('preview-handle').textContent = res.item.handle;
      $('preview-stats').textContent = `展示 ${res.item.views} · 赞 ${res.item.likes} · 藏 ${res.item.bookmarks}`;
      $('preview-text').textContent = res.item.text;
      $('preview-note').value = '';
      $('intel-preview').classList.remove('hidden');
      showToast('抓取成功');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '抓取预览';
    }
  });

  $('btn-intel-save').addEventListener('click', async () => {
    if (!state.fetchedIntel) return;
    await api('/api/intel', {
      method: 'POST',
      body: JSON.stringify({
        ...state.fetchedIntel,
        date: state.selectedDate,
        note: $('preview-note').value,
      }),
    });
    $('intel-preview').classList.add('hidden');
    $('intel-url').value = '';
    state.fetchedIntel = null;
    await refreshState();
    showToast('已归档到云端情报库');
  });

  $('intel-list').addEventListener('click', async (e) => {
    const id = e.target.dataset.delIntel;
    if (!id) return;
    await api(`/api/intel/${id}`, { method: 'DELETE' });
    await refreshState();
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function showApp() {
  $('auth-gate').classList.add('hidden');
  $('app-shell').classList.remove('hidden');
  $('mobile-bar').classList.remove('hidden');
  await refreshState();
}

async function boot() {
  applyTheme(localStorage.getItem('carbon-cloud-theme') || 'light');
  bindEvents();

  const cfgResp = await fetch('/api/config');
  state.config = await cfgResp.json();
  state.selectedDate = state.config.beijingToday;

  if (!state.config.authEnabled) {
    await showApp();
    return;
  }

  // Load Firebase Web SDK from official Google CDN
  await loadScript('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
  await loadScript('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js');

  window.firebase.initializeApp(state.config.firebaseConfig);
  state.firebaseAuth = window.firebase.auth();
  $('btn-signout').classList.remove('hidden');

  $('btn-google-signin').addEventListener('click', async () => {
    $('auth-error').textContent = '';
    try {
      const provider = new window.firebase.auth.GoogleAuthProvider();
      await state.firebaseAuth.signInWithPopup(provider);
    } catch (err) {
      $('auth-error').textContent = err.message || 'Google 登录失败';
    }
  });

  $('btn-signout').addEventListener('click', async () => {
    await state.firebaseAuth.signOut();
  });

  state.firebaseAuth.onAuthStateChanged(async (user) => {
    if (!user) {
      state.idToken = null;
      $('app-shell').classList.add('hidden');
      $('mobile-bar').classList.add('hidden');
      $('auth-gate').classList.remove('hidden');
      return;
    }
    try {
      state.idToken = await user.getIdToken();
      await showApp();
    } catch (err) {
      $('auth-error').textContent = err.message || '账号验证失败';
      $('app-shell').classList.add('hidden');
      $('auth-gate').classList.remove('hidden');
    }
  });
}

boot().catch((err) => {
  console.error(err);
  showToast(`初始化失败：${err.message}`);
});
