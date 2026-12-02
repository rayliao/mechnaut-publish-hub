import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAccessUrls } from './network.js';
import { generateQrSvg } from './qr.js';
import { resolveVideoPath, scanContentDir } from './scanner.js';
import { StateStore } from './state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function encodeContentDisposition(filename) {
  const asciiFallback = filename
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  const encodedUtf8 = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback || 'video'}"; filename*=UTF-8''${encodedUtf8}`;
}

function parseSingleRange(rangeHeader, fileSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) return { invalid: true };

  const [, startStr, endStr] = match;
  if (startStr === '' && endStr === '') return { invalid: true };

  let start;
  let end;
  if (startStr === '') {
    // Suffix byte range: bytes=-500
    const suffixLength = Number(endStr);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return { invalid: true };
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? fileSize - 1 : Number(endStr);
  }

  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= fileSize) {
    return { invalid: true };
  }

  end = Math.min(end, fileSize - 1);
  return { start, end };
}

async function readJsonBody(req, maxBytes = 16 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Payload too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function streamFileWithCleanup(res, filePath, options) {
  const stream = fs.createReadStream(filePath, options);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end();
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

export function createRequestHandler(config = {}) {
  const port = Number(config.port ?? process.env.PORT ?? 8090);
  const contentDir = path.resolve(config.contentDir ?? process.env.CONTENT_DIR ?? './sample-content/03-成片');
  const dataDir = path.resolve(config.dataDir ?? process.env.DATA_DIR ?? './data');
  const publicUrl = config.publicUrl ?? process.env.PUBLIC_URL ?? '';
  const stateStore = new StateStore(dataDir);

  const handler = async (req, res) => {
    try {
      const method = req.method || 'GET';
      const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = urlObj.pathname;

      // 1. Health & LAN QR Info
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, contentDir: path.basename(contentDir) });
      }

      if (pathname === '/api/info' && method === 'GET') {
        const urls = buildAccessUrls({
          port,
          publicUrl,
          requestHost: req.headers.host,
        });
        const endpoints = urls.map((entry) => ({
          ...entry,
          qrSvg: generateQrSvg(entry.url),
        }));
        return sendJson(res, 200, {
          port,
          contentDirName: path.basename(contentDir),
          endpoints,
        });
      }

      // 2. List items
      if (pathname === '/api/items' && method === 'GET') {
        const stateItems = await stateStore.getAll();
        const { items, dirMissing } = await scanContentDir(contentDir, stateItems);
        const publishedCount = items.filter((item) => item.status === 'published').length;
        return sendJson(res, 200, {
          items,
          dirMissing,
          counts: {
            all: items.length,
            pending: items.length - publishedCount,
            published: publishedCount,
          },
        });
      }

      // 3. Toggle status: PUT/POST /api/state/:id
      const stateMatch = /^\/api\/state\/([^/]+)$/.exec(pathname);
      if (stateMatch && (method === 'PUT' || method === 'POST')) {
        let id;
        try {
          id = decodeURIComponent(stateMatch[1]);
        } catch {
          return sendError(res, 400, 'Invalid video id');
        }

        const video = await resolveVideoPath(contentDir, id);
        if (!video) {
          return sendError(res, 404, 'Video not found');
        }

        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          return sendError(res, 400, 'Invalid JSON body');
        }

        const status = body?.status;
        if (status !== 'pending' && status !== 'published') {
          return sendError(res, 400, 'status must be "pending" or "published"');
        }

        const saved = await stateStore.setStatus(id, status);
        return sendJson(res, 200, { id, ...saved });
      }

      // 4. Video stream (HTTP Range) & Download
      const videoMatch = /^\/api\/videos\/([^/]+)\/(stream|download)$/.exec(pathname);
      if (videoMatch && (method === 'GET' || method === 'HEAD')) {
        let id;
        try {
          id = decodeURIComponent(videoMatch[1]);
        } catch {
          return sendError(res, 400, 'Invalid video id');
        }
        const action = videoMatch[2];
        const video = await resolveVideoPath(contentDir, id);
        if (!video) {
          return sendError(res, 404, 'Video not found');
        }

        const { fullPath, stat, mime, filename } = video;
        const fileSize = stat.size;

        if (action === 'download') {
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': fileSize,
            'Content-Disposition': encodeContentDisposition(filename),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-cache',
          });
          if (method === 'HEAD') return res.end();
          return streamFileWithCleanup(res, fullPath);
        }

        // Stream with strict HTTP Range support (required by iOS Safari & seeking)
        const rangeHeader = req.headers.range;
        if (rangeHeader) {
          const parsed = parseSingleRange(rangeHeader, fileSize);
          if (!parsed || parsed.invalid) {
            res.writeHead(416, {
              'Content-Range': `bytes */${fileSize}`,
            });
            return res.end();
          }

          const { start, end } = parsed;
          const chunkSize = end - start + 1;
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunkSize,
            'Content-Type': mime,
            'Cache-Control': 'no-cache',
          });
          if (method === 'HEAD') return res.end();
          return streamFileWithCleanup(res, fullPath, { start, end });
        }

        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': fileSize,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
        });
        if (method === 'HEAD') return res.end();
        return streamFileWithCleanup(res, fullPath);
      }

      // 5. Static frontend files
      if (method === 'GET' || method === 'HEAD') {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const filePath = path.resolve(PUBLIC_DIR, rel);
        if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
          return sendError(res, 403, 'Forbidden');
        }
        try {
          const stat = await fsp.stat(filePath);
          if (stat.isFile()) {
            const ext = path.extname(filePath).toLowerCase();
            res.writeHead(200, {
              'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
              'Content-Length': stat.size,
              'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
            });
            if (method === 'HEAD') return res.end();
            return streamFileWithCleanup(res, filePath);
          }
        } catch {
          // fall through to 404
        }
      }

      return sendError(res, 404, 'Not found');
    } catch (err) {
      return sendError(res, 500, err instanceof Error ? err.message : 'Internal server error');
    }
  };

  return { handler, stateStore, contentDir, dataDir, port };
}

export function createPublishHubServer(config = {}) {
  const ctx = createRequestHandler(config);
  const server = http.createServer(ctx.handler);
  return { server, ...ctx };
}

// Run directly when executed as main module
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 8090);
  const { server, contentDir, dataDir } = createPublishHubServer({ port });

  server.listen(port, host, () => {
    const urls = buildAccessUrls({ port, publicUrl: process.env.PUBLIC_URL || '' });
    console.log('Mechnaut 局域网发布台已启动');
    console.log(`  内容目录 (只读扫描): ${contentDir}`);
    console.log(`  状态目录 (独立持久化): ${dataDir}`);
    for (const item of urls) {
      console.log(`  ${item.label}: ${item.url}`);
    }
  });
}
