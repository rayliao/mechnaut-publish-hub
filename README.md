# Mechnaut · 局域网发布台（一期）

> 手机浏览器打开发布台，一页完成 **「看片 → 下载视频 → 一键复制文案 → 标为已发」**，然后去手机 TikTok / IG App 手动发布（保持手机设备与 IP 环境一致性，不碰平台接口、不存 Cookie、不暴露公网）。

## 特性（覆盖需求单全部 P0 + P1）

- **零外部依赖**：纯 Node.js 22 原生实现，Docker 构建无需下载任何 npm 包，国内网络零超时。
- **卡片倒序列表 + 筛选**：扫描 `03-成片/`（`.mp4` / `.mov` / `.m4v` / `.webm`），自动过滤 macOS SMB 生成的 `._*` 隐藏文件，按修改时间倒序，支持「全部 / 待发 / 已发」筛选。
- **HTTP Range 分段预览**：完整实现 `206 Partial Content`，iOS Safari / Android Chrome 直接播放并任意拖动进度条。
- **原片下载**：带 RFC 5987 中文文件名编码的 `Content-Disposition: attachment`，不做转码压缩。
- **HTTP 局域网一键复制**：在非 HTTPS 局域网下自动回退兼容模式，iOS / Android 均可一键整段复制 `.md` 原文。
- **状态独立持久化**：写入独立 `DATA_DIR/state.json`（原子写入防断电损坏），`03-成片/` 以只读挂载绝不污染。
- **离线二维码 + 目标标签 + 空状态指引**：纯本地 SVG 生成二维码（不连外网），支持 `.json` 读取 `title` 与 `targets`。

## 目录与命名契约

```txt
Mechnaut-Content/
├── 01-素材-raw/
├── 02-工程/
├── 03-成片/                     ← 发布台唯一数据源（只读）
│   ├── V001-心脏-拼装延时.mp4
│   ├── V001-心脏-拼装延时.md     ← 同名文案（可选，纯文本整段复制）
│   └── V001-心脏-拼装延时.json   ← 可选元数据
├── 04-封面与物料/
└── 05-已发布/                   ← 归档，不扫描
```

`*.json` 示例：

```json
{
  "title": "机械心脏 · 60 秒拼装",
  "targets": ["美区 TikTok 玩家号", "IG 品牌号"]
}
```

## 快速部署（fnOS 飞牛 OS · Docker Compose 首选）

1. 在路由器为 fnOS 主机绑定固定内网 IP（假设为 `192.168.1.50`），并在 fnOS 系统设置中关闭自动休眠与硬盘休眠。
2. 在 fnOS 创建 SMB 共享目录 `Mechnaut-Content`，让 M4 访达挂载 `smb://192.168.1.50` 并将剪映导出路径设为 `03-成片`。
3. 克隆仓库并修改 `docker-compose.yml` 中的宿主机目录路径与 `PUBLIC_URL`：

```bash
git clone <你的私有仓库地址> mechnaut-publish-hub
cd mechnaut-publish-hub
# 编辑 docker-compose.yml，确认 /vol1/1000/Mechnaut-Content/03-成片 与 PUBLIC_URL
docker compose up -d --build
```

4. 打开 `http://192.168.1.50:8090`，点右上角「扫码」即可用手机直接进入。

## 本地直接运行（Mac / Windows 备选）

需 Node.js ≥ 20：

```bash
CONTENT_DIR=/path/to/Mechnaut-Content/03-成片 DATA_DIR=./data PORT=8090 npm start
```

Windows PowerShell 示例：

```powershell
$env:CONTENT_DIR="D:\Mechnaut-Content\03-成片"
$env:DATA_DIR="D:\mechnaut-publish-hub\data"
$env:PORT="8090"
npm start
```

## 自动化测试

```bash
npm test
```
