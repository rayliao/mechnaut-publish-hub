import fs from 'node:fs/promises';
import path from 'node:path';

export const VIDEO_MIME_MAP = new Map([
  ['.mp4', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.m4v', 'video/x-m4v'],
  ['.webm', 'video/webm'],
]);

/**
 * 校验文件名安全：仅允许位于 03-成片 根目录的直接视频文件，防止路径穿越和苹果双叉垃圾文件。
 */
export function isSafeVideoFilename(filename) {
  if (typeof filename !== 'string' || filename.length === 0) return false;
  if (filename.startsWith('.')) return false; // 过滤 .DS_Store 与 macOS SMB 自动生成的 ._* 文件
  if (filename.includes('/') || filename.includes('\\') || filename.includes('\0')) return false;
  if (path.basename(filename) !== filename) return false;
  const ext = path.extname(filename).toLowerCase();
  return VIDEO_MIME_MAP.has(ext);
}

export function getVideoMime(filename) {
  return VIDEO_MIME_MAP.get(path.extname(filename).toLowerCase()) || 'application/octet-stream';
}

async function readOptionalText(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    return null;
  }
}

async function readOptionalMeta(filePath) {
  const raw = await readOptionalText(filePath);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const title = typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : null;
    const targets = Array.isArray(parsed.targets)
      ? parsed.targets.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim())
      : [];
    return { title, targets };
  } catch {
    return null;
  }
}

/**
 * 扫描内容目录（03-成片），返回按修改时间倒序排列的视频条目。
 */
export async function scanContentDir(contentDir, stateItems = {}) {
  const resolvedDir = path.resolve(contentDir);
  let entries;
  try {
    entries = await fs.readdir(resolvedDir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { items: [], dirMissing: true };
    }
    throw err;
  }

  const videoNames = entries
    .filter((entry) => entry.isFile() && isSafeVideoFilename(entry.name))
    .map((entry) => entry.name);

  const items = await Promise.all(
    videoNames.map(async (filename) => {
      const fullPath = path.join(resolvedDir, filename);
      const stat = await fs.stat(fullPath);
      const ext = path.extname(filename);
      const stem = filename.slice(0, -ext.length);

      const [captionRaw, meta] = await Promise.all([
        readOptionalText(path.join(resolvedDir, `${stem}.md`)),
        readOptionalMeta(path.join(resolvedDir, `${stem}.json`)),
      ]);

      const stateRecord = stateItems[filename];
      const status = stateRecord && stateRecord.status === 'published' ? 'published' : 'pending';

      return {
        id: filename,
        filename,
        stem,
        title: meta?.title || stem,
        targets: meta?.targets || [],
        caption: captionRaw ?? '',
        hasCaption: captionRaw !== null && captionRaw.trim().length > 0,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        updatedAt: new Date(stat.mtimeMs).toISOString(),
        mime: getVideoMime(filename),
        status,
        statusUpdatedAt: stateRecord?.updatedAt || null,
      };
    })
  );

  items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.filename.localeCompare(b.filename, 'zh-CN'));
  return { items, dirMissing: false };
}

/**
 * 解析并校验某个视频文件的安全磁盘路径。
 */
export async function resolveVideoPath(contentDir, id) {
  if (!isSafeVideoFilename(id)) {
    return null;
  }
  const resolvedDir = path.resolve(contentDir);
  const fullPath = path.resolve(resolvedDir, id);
  if (path.dirname(fullPath) !== resolvedDir) {
    return null;
  }
  try {
    const stat = await fs.stat(fullPath);
    if (!stat.isFile()) return null;
    return { fullPath, stat, mime: getVideoMime(id), filename: id };
  } catch {
    return null;
  }
}
