const state = {
  items: [],
  counts: { all: 0, pending: 0, published: 0 },
  dirMissing: false,
  filter: 'all',
  endpoints: [],
  activeEndpointIndex: 0,
};

const cardListEl = document.getElementById('cardList');
const statusBannerEl = document.getElementById('statusBanner');
const countAllEl = document.getElementById('countAll');
const countPendingEl = document.getElementById('countPending');
const countPublishedEl = document.getElementById('countPublished');
const refreshBtn = document.getElementById('refreshBtn');
const qrBtn = document.getElementById('qrBtn');
const qrModal = document.getElementById('qrModal');
const qrCloseBtn = document.getElementById('qrCloseBtn');
const qrSwitcher = document.getElementById('qrSwitcher');
const qrSvgWrap = document.getElementById('qrSvgWrap');
const qrUrlText = document.getElementById('qrUrlText');
const qrCopyUrlBtn = document.getElementById('qrCopyUrlBtn');
const toastEl = document.getElementById('toast');

let toastTimer = null;

function showToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2400);
}

/**
 * 兼容 HTTPS 与非 HTTPS 局域网（iOS Safari / Android Chrome）的剪贴板复制。
 */
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退到 execCommand
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.width = '2px';
  textarea.style.height = '2px';
  textarea.style.padding = '0';
  textarea.style.border = 'none';
  textarea.style.outline = 'none';
  textarea.style.boxShadow = 'none';
  textarea.style.background = 'transparent';
  textarea.style.opacity = '0';
  textarea.style.fontSize = '16px'; // 防止 iOS Safari 聚焦时自动放大页面
  document.body.appendChild(textarea);

  let ok = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return ok;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function updateCounts() {
  const published = state.items.filter((i) => i.status === 'published').length;
  state.counts = {
    all: state.items.length,
    pending: state.items.length - published,
    published,
  };
  countAllEl.textContent = String(state.counts.all);
  countPendingEl.textContent = String(state.counts.pending);
  countPublishedEl.textContent = String(state.counts.published);
}

function renderEmptyState() {
  const wrap = document.createElement('div');
  wrap.className = 'empty-state';

  const heading = document.createElement('h2');
  const desc = document.createElement('p');

  if (state.dirMissing) {
    heading.textContent = '未找到 03-成片 目录';
    desc.textContent = '请检查服务端 CONTENT_DIR 配置或 fnOS Docker 挂载路径是否正确指向 Mechnaut-Content/03-成片。';
  } else if (state.items.length > 0 && state.filter === 'pending') {
    heading.textContent = '待发列表已清空';
    desc.textContent = '当前所有成片都已标记为「已发」，可切换「全部」或「已发」回看，或用 M4 导出新片后点右上角刷新。';
    wrap.append(heading, desc);
    return wrap;
  } else if (state.items.length > 0 && state.filter === 'published') {
    heading.textContent = '还没有已发记录';
    desc.textContent = '去「待发」挑一条视频下载、复制文案去 TikTok / IG 发完后，回来点「标为已发」。';
    wrap.append(heading, desc);
    return wrap;
  } else {
    heading.textContent = '03-成片 目录里还没有视频';
    desc.textContent = '在 M4 访达挂载 SMB 共享后，将剪映成片直接导出到 03-成片 目录，再点右上角「刷新」即可出现卡片。';
  }

  const code = document.createElement('pre');
  code.className = 'empty-code';
  code.textContent = [
    'Mechnaut-Content/03-成片/',
    '├── V001-心脏-拼装延时.mp4      ← 视频（支持 mp4/mov/m4v/webm）',
    '├── V001-心脏-拼装延时.md       ← 同名纯文本英文文案（可选）',
    '└── V001-心脏-拼装延时.json     ← 可选元数据：',
    '    {"title":"机械心脏 · 60 秒拼装","targets":["美区 TikTok 玩家号","IG 品牌号"]}',
  ].join('\n');

  wrap.append(heading, desc, code);
  return wrap;
}

function createCard(item) {
  const isPublished = item.status === 'published';
  const encodedId = encodeURIComponent(item.id);
  const streamUrl = `/api/videos/${encodedId}/stream`;
  const downloadUrl = `/api/videos/${encodedId}/download`;

  const card = document.createElement('article');
  card.className = `card${isPublished ? ' is-published' : ''}`;
  card.dataset.id = item.id;

  // Header
  const head = document.createElement('div');
  head.className = 'card-head';

  const titleRow = document.createElement('div');
  titleRow.className = 'card-title-row';

  const title = document.createElement('h2');
  title.className = 'card-title';
  title.textContent = item.title;

  const pill = document.createElement('span');
  pill.className = `status-pill ${isPublished ? 'is-published' : 'is-pending'}`;
  pill.textContent = isPublished ? '已发' : '待发';

  titleRow.append(title, pill);
  head.append(titleRow);

  if (Array.isArray(item.targets) && item.targets.length > 0) {
    const tagList = document.createElement('div');
    tagList.className = 'target-list';
    for (const target of item.targets) {
      const tag = document.createElement('span');
      tag.className = 'target-tag';
      tag.textContent = target;
      tagList.append(tag);
    }
    head.append(tagList);
  }

  const meta = document.createElement('div');
  meta.className = 'meta-line';
  meta.textContent = `${item.filename} · ${formatBytes(item.size)} · ${formatTime(item.updatedAt)}`;
  head.append(meta);

  // Video Preview
  const videoWrap = document.createElement('div');
  videoWrap.className = 'video-wrap';
  const video = document.createElement('video');
  video.className = 'video-player';
  video.controls = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.preload = 'metadata';
  video.src = streamUrl;
  videoWrap.append(video);

  // Caption Box
  const captionBox = document.createElement('div');
  captionBox.className = 'caption-box';

  const captionLabel = document.createElement('div');
  captionLabel.className = 'caption-label';
  const labelLeft = document.createElement('span');
  labelLeft.textContent = item.hasCaption ? `文案（${item.stem}.md）` : '文案';
  captionLabel.append(labelLeft);

  const captionPre = document.createElement('pre');
  captionPre.className = `caption-text${item.hasCaption ? '' : ' is-empty'}`;
  captionPre.textContent = item.hasCaption
    ? item.caption
    : `未找到同名 ${item.stem}.md，可直接下载视频去手机发。`;

  captionBox.append(captionLabel, captionPre);

  // Actions
  const actionsGrid = document.createElement('div');
  actionsGrid.className = 'actions-grid';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-primary';
  copyBtn.textContent = '一键复制文案';
  copyBtn.disabled = !item.hasCaption;
  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(item.caption);
    if (ok) {
      copyBtn.textContent = '已复制 ✓';
      showToast('文案已复制，去 TikTok / IG 粘贴即可');
      setTimeout(() => {
        copyBtn.textContent = '一键复制文案';
      }, 1800);
    } else {
      showToast('自动复制失败，请长按上方文案手动复制');
    }
  });

  const subRow = document.createElement('div');
  subRow.className = 'actions-subrow';

  const downloadLink = document.createElement('a');
  downloadLink.className = 'btn btn-secondary';
  downloadLink.href = downloadUrl;
  downloadLink.setAttribute('download', item.filename);
  downloadLink.textContent = '下载视频';
  downloadLink.addEventListener('click', () => {
    showToast('开始下载视频…');
  });

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = `btn ${isPublished ? 'btn-secondary' : 'btn-success'}`;
  toggleBtn.textContent = isPublished ? '改回待发' : '标为已发';
  toggleBtn.addEventListener('click', async () => {
    const nextStatus = item.status === 'published' ? 'pending' : 'published';
    toggleBtn.disabled = true;
    try {
      const res = await fetch(`/api/state/${encodedId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      item.status = data.status;
      item.statusUpdatedAt = data.updatedAt;
      updateCounts();
      renderCards();
      showToast(nextStatus === 'published' ? '已标记为「已发」' : '已改回「待发」');
    } catch {
      toggleBtn.disabled = false;
      showToast('状态保存失败，请检查网络连接');
    }
  });

  subRow.append(downloadLink, toggleBtn);
  actionsGrid.append(copyBtn, subRow);

  card.append(head, videoWrap, captionBox, actionsGrid);
  return card;
}

function renderCards() {
  cardListEl.innerHTML = '';
  const visible = state.items.filter((item) => {
    if (state.filter === 'all') return true;
    return item.status === state.filter;
  });

  if (visible.length === 0) {
    cardListEl.append(renderEmptyState());
    return;
  }

  for (const item of visible) {
    cardListEl.append(createCard(item));
  }
}

async function fetchItems({ silent = false } = {}) {
  refreshBtn.disabled = true;
  try {
    const res = await fetch('/api/items', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.items = Array.isArray(data.items) ? data.items : [];
    state.dirMissing = Boolean(data.dirMissing);
    statusBannerEl.hidden = true;
    updateCounts();
    renderCards();
    if (!silent) showToast(`已刷新（共 ${state.items.length} 条）`);
  } catch (err) {
    statusBannerEl.textContent = `无法加载内容列表：${err.message || '请检查局域网连接'}`;
    statusBannerEl.hidden = false;
  } finally {
    refreshBtn.disabled = false;
  }
}

function renderQrEndpoint(index) {
  const endpoint = state.endpoints[index];
  if (!endpoint) return;
  state.activeEndpointIndex = index;
  qrSvgWrap.innerHTML = endpoint.qrSvg;
  qrUrlText.textContent = endpoint.url;

  qrSwitcher.querySelectorAll('.qr-chip').forEach((btn, i) => {
    btn.classList.toggle('is-active', i === index);
  });
}

async function openQrModal() {
  try {
    const res = await fetch('/api/info', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.endpoints = Array.isArray(data.endpoints) ? data.endpoints : [];

    qrSwitcher.innerHTML = '';
    if (state.endpoints.length > 1) {
      qrSwitcher.hidden = false;
      state.endpoints.forEach((ep, idx) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'qr-chip';
        chip.textContent = ep.label;
        chip.addEventListener('click', () => renderQrEndpoint(idx));
        qrSwitcher.append(chip);
      });
    } else {
      qrSwitcher.hidden = true;
    }

    renderQrEndpoint(0);
    qrModal.hidden = false;
  } catch {
    showToast('二维码加载失败');
  }
}

function closeQrModal() {
  qrModal.hidden = true;
}

// Event bindings
document.querySelectorAll('.filter-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    state.filter = tab.dataset.filter || 'all';
    document.querySelectorAll('.filter-tab').forEach((el) => {
      el.classList.toggle('is-active', el === tab);
    });
    renderCards();
  });
});

refreshBtn.addEventListener('click', () => fetchItems({ silent: false }));
qrBtn.addEventListener('click', openQrModal);
qrCloseBtn.addEventListener('click', closeQrModal);
qrModal.addEventListener('click', (e) => {
  if (e.target === qrModal) closeQrModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !qrModal.hidden) closeQrModal();
});

qrCopyUrlBtn.addEventListener('click', async () => {
  const current = state.endpoints[state.activeEndpointIndex];
  if (!current) return;
  const ok = await copyText(current.url);
  showToast(ok ? '内网地址已复制' : '复制失败，请手动选中地址');
});

fetchItems({ silent: true });
