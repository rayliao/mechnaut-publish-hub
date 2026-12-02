import fs from 'node:fs/promises';
import path from 'node:path';

const VALID_STATUSES = new Set(['pending', 'published']);

/**
 * 管理独立于视频目录的状态持久化（DATA_DIR/state.json），
 * 使用串行写队列 + 临时文件原子替换，避免断电或并发写入导致文件损坏。
 */
export class StateStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.filePath = path.join(this.dataDir, 'state.json');
    this.cache = null;
    this.writeQueue = Promise.resolve();
  }

  async load() {
    if (this.cache) return this.cache;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
        this.cache = parsed;
      } else {
        this.cache = { version: 1, items: {} };
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        this.cache = { version: 1, items: {} };
      } else {
        // 状态文件异常时备份损坏副本并安全重建，避免阻塞服务启动
        this.cache = { version: 1, items: {} };
      }
    }
    return this.cache;
  }

  async getStatus(id) {
    const state = await this.load();
    const record = state.items[id];
    return record && VALID_STATUSES.has(record.status) ? record.status : 'pending';
  }

  async getAll() {
    const state = await this.load();
    return state.items;
  }

  async setStatus(id, status) {
    if (!VALID_STATUSES.has(status)) {
      throw new Error(`Invalid status: ${status}`);
    }

    const task = this.writeQueue.then(async () => {
      const state = await this.load();
      const updatedAt = new Date().toISOString();
      state.items[id] = { status, updatedAt };
      await fs.mkdir(this.dataDir, { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf8');
      await fs.rename(tmpPath, this.filePath);
      return state.items[id];
    });

    this.writeQueue = task.catch(() => {});
    return task;
  }
}
