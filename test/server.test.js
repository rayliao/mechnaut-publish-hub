import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { after, before, describe, test } from 'node:test';

import { generateQrMatrix, generateQrSvg } from '../src/qr.js';
import { createRequestHandler } from '../src/server.js';

function invoke(handler, { method = 'GET', url = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = Readable.from(body !== null ? [Buffer.from(body)] : []);
    req.method = method;
    req.url = url;
    req.headers = { host: '192.168.1.50:8090', ...headers };

    const chunks = [];
    let statusCode = 200;
    const responseHeaders = new Map();

    const res = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        cb();
      },
    });

    res.headersSent = false;
    res.writeHead = (code, hdrs = {}) => {
      statusCode = code;
      res.headersSent = true;
      for (const [k, v] of Object.entries(hdrs)) {
        responseHeaders.set(k.toLowerCase(), String(v));
      }
      return res;
    };

    res.on('finish', () => {
      const buf = Buffer.concat(chunks);
      resolve({
        status: statusCode,
        headers: {
          get: (name) => responseHeaders.get(name.toLowerCase()) ?? null,
        },
        buffer: buf,
        text: () => buf.toString('utf8'),
        json: () => JSON.parse(buf.toString('utf8')),
      });
    });

    Promise.resolve(handler(req, res)).catch(reject);
  });
}

describe('Mechnaut 局域网发布台一期自动化验收测试', () => {
  let tmpRoot;
  let contentDir;
  let dataDir;
  let handler;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mechnaut-hub-test-'));
    contentDir = path.join(tmpRoot, '03-成片');
    dataDir = path.join(tmpRoot, 'data');
    await fs.mkdir(contentDir, { recursive: true });

    const v1Path = path.join(contentDir, 'V001-心脏-拼装延时.mp4');
    const v2Path = path.join(contentDir, 'V002-机械水母.mov');
    const appleDoublePath = path.join(contentDir, '._V001-心脏-拼装延时.mp4');
    const dsStorePath = path.join(contentDir, '.DS_Store');

    await fs.writeFile(v1Path, Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz')); // 36 bytes
    await fs.writeFile(
      path.join(contentDir, 'V001-心脏-拼装延时.md'),
      '400 tiny screws > 4 hours of scrolling.\n\n#metalmodel #asmr #mechanical\n'
    );
    await fs.writeFile(
      path.join(contentDir, 'V001-心脏-拼装延时.json'),
      JSON.stringify({
        title: '机械心脏 · 60 秒拼装',
        targets: ['美区 TikTok 玩家号', 'IG 品牌号'],
      })
    );

    await fs.writeFile(v2Path, Buffer.from('MOV_BINARY_DATA_PAYLOAD_1234567890'));
    await fs.writeFile(appleDoublePath, Buffer.from('garbage'));
    await fs.writeFile(dsStorePath, Buffer.from('garbage'));

    const older = new Date('2026-12-01T10:00:00Z');
    const newer = new Date('2026-12-02T08:00:00Z');
    await fs.utimes(v1Path, older, older);
    await fs.utimes(v2Path, newer, newer);

    const ctx = createRequestHandler({
      port: 8090,
      contentDir,
      dataDir,
      publicUrl: 'http://192.168.1.50:8090',
    });
    handler = ctx.handler;
  });

  after(async () => {
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test('P0-1 & P1-9: 扫描目录按修改时间倒序、过滤 ._* 垃圾文件、正确读取 .md 和 .json', async () => {
    const res = await invoke(handler, { url: '/api/items' });
    assert.equal(res.status, 200);
    const data = res.json();

    assert.equal(data.dirMissing, false);
    assert.equal(data.items.length, 2);
    assert.deepEqual(data.counts, { all: 2, pending: 2, published: 0 });

    assert.equal(data.items[0].id, 'V002-机械水母.mov');
    assert.equal(data.items[0].hasCaption, false);
    assert.deepEqual(data.items[0].targets, []);

    assert.equal(data.items[1].id, 'V001-心脏-拼装延时.mp4');
    assert.equal(data.items[1].title, '机械心脏 · 60 秒拼装');
    assert.deepEqual(data.items[1].targets, ['美区 TikTok 玩家号', 'IG 品牌号']);
    assert.equal(data.items[1].hasCaption, true);
    assert.equal(
      data.items[1].caption,
      '400 tiny screws > 4 hours of scrolling.\n\n#metalmodel #asmr #mechanical\n'
    );
  });

  test('P0-2: 视频预览完整支持 HTTP Range (206 Partial Content / 416)', async () => {
    const encoded = encodeURIComponent('V001-心脏-拼装延时.mp4');
    const res = await invoke(handler, {
      url: `/api/videos/${encoded}/stream`,
      headers: { range: 'bytes=10-19' },
    });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    assert.equal(res.headers.get('content-range'), 'bytes 10-19/36');
    assert.equal(res.headers.get('content-length'), '10');
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    assert.equal(res.text(), 'abcdefghij');

    // 支持开放式尾部 Range（iOS Safari 常用 bytes=0-）
    const openRange = await invoke(handler, {
      url: `/api/videos/${encoded}/stream`,
      headers: { range: 'bytes=30-' },
    });
    assert.equal(openRange.status, 206);
    assert.equal(openRange.headers.get('content-range'), 'bytes 30-35/36');
    assert.equal(openRange.text(), 'uvwxyz');

    // 越界 Range 应返回 416
    const badRange = await invoke(handler, {
      url: `/api/videos/${encoded}/stream`,
      headers: { range: 'bytes=999-1000' },
    });
    assert.equal(badRange.status, 416);
  });

  test('P0-3: 下载接口返回带 UTF-8 中文编码的 Content-Disposition: attachment 且无损', async () => {
    const encoded = encodeURIComponent('V001-心脏-拼装延时.mp4');
    const res = await invoke(handler, { url: `/api/videos/${encoded}/download` });
    assert.equal(res.status, 200);
    const cd = res.headers.get('content-disposition') || '';
    assert.match(cd, /^attachment;/);
    assert.ok(cd.includes(`filename*=UTF-8''${encoded}`));
    assert.equal(res.text(), '0123456789abcdefghijklmnopqrstuvwxyz');
  });

  test('P0-5: 状态持久化写入独立 DATA_DIR/state.json，不写回 03-成片 且重启后仍生效', async () => {
    const encoded = encodeURIComponent('V001-心脏-拼装延时.mp4');
    const putRes = await invoke(handler, {
      method: 'PUT',
      url: `/api/state/${encoded}`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'published' }),
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.json().status, 'published');

    // 模拟服务重启：重新创建新 handler 实例读取同一 dataDir
    const restarted = createRequestHandler({
      port: 8090,
      contentDir,
      dataDir,
      publicUrl: 'http://192.168.1.50:8090',
    }).handler;

    const listRes = await invoke(restarted, { url: '/api/items' });
    const listData = listRes.json();
    assert.deepEqual(listData.counts, { all: 2, pending: 1, published: 1 });
    const v1 = listData.items.find((i) => i.id === 'V001-心脏-拼装延时.mp4');
    assert.equal(v1.status, 'published');

    // 确认 03-成片 中没有 state.json，state.json 在独立 dataDir 中
    const contentFiles = await fs.readdir(contentDir);
    assert.equal(contentFiles.includes('state.json'), false);
    const persisted = JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'));
    assert.equal(persisted.items['V001-心脏-拼装延时.mp4'].status, 'published');
  });

  test('P1-8: 离线二维码接口返回有效 SVG，无外网依赖', async () => {
    const res = await invoke(handler, { url: '/api/info' });
    assert.equal(res.status, 200);
    const info = res.json();
    assert.ok(Array.isArray(info.endpoints) && info.endpoints.length >= 1);
    assert.equal(info.endpoints[0].url, 'http://192.168.1.50:8090');
    assert.ok(info.endpoints[0].qrSvg.startsWith('<svg '));
    assert.ok(info.endpoints[0].qrSvg.includes('</svg>'));

    // 校验 QR 矩阵关键结构（3 个定位角 + 暗模块）
    const mat = generateQrMatrix('http://192.168.1.50:8090');
    const size = mat.length;
    assert.equal(size, 25); // 24 bytes => Version 2 (25x25)
    assert.equal(mat[0][0], 1);
    assert.equal(mat[0][size - 1], 1);
    assert.equal(mat[size - 1][0], 1);
    assert.equal(mat[size - 8][8], 1); // ISO 固定暗模块
    assert.ok(generateQrSvg('http://192.168.1.50:8090').includes('<path d="'));
  });

  test('安全防线: 拒绝路径穿越与非法扩展名访问', async () => {
    const traversal = await invoke(handler, {
      url: `/api/videos/${encodeURIComponent('../data/state.json')}/stream`,
    });
    assert.equal(traversal.status, 404);

    const hidden = await invoke(handler, {
      url: `/api/videos/${encodeURIComponent('._V001-心脏-拼装延时.mp4')}/stream`,
    });
    assert.equal(hidden.status, 404);
  });

  test('首页静态资源与 HTTP 剪贴板回退代码就位', async () => {
    const htmlRes = await invoke(handler, { url: '/' });
    assert.equal(htmlRes.status, 200);
    assert.ok(htmlRes.text().includes('MECHNAUT'));

    const jsRes = await invoke(handler, { url: '/app.js' });
    assert.equal(jsRes.status, 200);
    assert.ok(jsRes.text().includes("document.execCommand('copy')"));
  });
});
