import os from 'node:os';

function isPrivateIpv4(address) {
  return (
    address.startsWith('192.168.') ||
    address.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(address)
  );
}

function scoreInterface(name, address) {
  const lower = name.toLowerCase();
  let score = 0;

  if (address.startsWith('192.168.')) score += 40;
  else if (address.startsWith('10.')) score += 30;
  else if (isPrivateIpv4(address)) score += 20;

  if (/^(en|eth|wlan|wi-fi|wifi|eno|enp|wlp)/.test(lower)) score += 30;
  if (/(docker|veth|br-|virbr|utun|tun|tap|tailscale|vmnet|vbox)/.test(lower)) score -= 50;

  return score;
}

/**
 * 探测本机可用的局域网 IPv4 地址，按最可能供手机访问的网卡排序。
 */
export function detectLanIps() {
  const nets = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const item of list) {
      const isV4 = item.family === 'IPv4' || item.family === 4;
      if (!isV4 || item.internal) continue;
      if (!item.address || item.address.startsWith('169.254.')) continue;
      candidates.push({
        interface: name,
        address: item.address,
        score: scoreInterface(name, item.address),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));

  const seen = new Set();
  return candidates.filter((c) => {
    if (seen.has(c.address)) return false;
    seen.add(c.address);
    return true;
  });
}

export function buildAccessUrls({ port, publicUrl, requestHost }) {
  const urls = [];
  const pushUnique = (label, url) => {
    const normalized = url.replace(/\/+$/, '');
    if (!urls.some((item) => item.url === normalized)) {
      urls.push({ label, url: normalized });
    }
  };

  if (publicUrl && publicUrl.trim()) {
    pushUnique('固定内网地址', publicUrl.trim());
  }

  if (requestHost && !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(requestHost)) {
    pushUnique('当前访问地址', `http://${requestHost}`);
  }

  for (const item of detectLanIps()) {
    pushUnique(`局域网 (${item.interface})`, `http://${item.address}:${port}`);
  }

  if (urls.length === 0) {
    pushUnique('本机地址', `http://127.0.0.1:${port}`);
  }

  return urls;
}
