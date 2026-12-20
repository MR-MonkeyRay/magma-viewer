<h1 align="center">Magma Viewer</h1>

<p align="center">定时保存 Magma 画板图片，并通过网页浏览和管理历史记录。</p>

<p align="center"><a href="./LICENSE"><img src="https://img.shields.io/badge/License-GPL%20v3-22C55E?style=flat-square" alt="License: GPL v3"></a></p>

## 核心亮点

- 定时抓取画板图片，内容变化时保存历史版本。
- 在网页中查看画板、浏览历史图片并下载。
- 在管理后台添加画板、调整抓取计划和更新 Cookie。
- 支持多个画板、画板归档和可选的 Webhook 告警。
- 通过公开的只读 API 获取画板信息和图片地址。

## 架构

```text
             ┌────── Magma Viewer ──────┐
┌─────────┐  │  ┌─────────┐             │      ┌─────────┐
│  Magma  │──┼─▶│ Fetcher │─────────────┼────▶│ Storage │
└─────────┘  │  └─────────┘             │      └─────────┘
             │                          │          │
             │  ┌─────────┐             │          │
┌─────────┐  │  │   Web   │◀────────────┼──────────┘
│ Browser │──┼─▶│ server  │             │
└─────────┘  │  └─────────┘             │
             └──────────────────────────┘
```

## 快速开始

需要 Docker 和 Docker Compose。以下命令在仓库根目录执行：

```bash
cp deploy/compose/config.example.yaml deploy/compose/config.yaml
```

编辑 `deploy/compose/config.yaml`：将 `admin.password` 改为自己的密码。不要把配置文件或 Cookie 提交到公开仓库。

```bash
docker compose -f deploy/compose/docker-compose.yml up -d
```

1. 打开 `http://localhost:8080/admin`，使用管理员账号登录。
2. 点击「新建画板」，填写名称和画板 ID（画板链接 `https://magma.com/d/` 后面的部分），选择图片格式（默认 JPG）后点击「创建画板」。新画板默认暂停。
3. 保存 Cookie：在画板页点击「去设置 Cookie」保存共享 Cookie，或在画板「设置」中选择「画板单独设置」保存。
4. 回到该画板页面，点击「先抓一张试试」（或「立即抓取」），确认第一张图片已保存。
5. 点击「开启自动抓取」，或打开「按计划自动抓取」开关。
6. 打开 `http://localhost:8080` 浏览图片。

### 访问范围

未登录的访问者可以浏览画板、打开和下载图片、缩略图与预览，并下载单次最多 10 张图片打包的 ZIP。公开 API（见下文）遵循同样的规则。隐藏的画板只是不在画板列表中显示，知道链接的人仍可打开。管理员密码只保护管理后台（`/admin`）及管理操作。若内容需要保密，请在网络或反向代理层保护整个站点，例如仅允许内网或 VPN 访问，或在 nginx 前加访问认证。

## 公开 API

公开 API 为只读接口，无需登录，返回 JSON 和图片地址，不直接返回图片；可用于聊天机器人，或自行生成视频、GIF。

| 接口 | 说明 |
|---|---|
| `GET /api/v1/latest?limit=N` | 最近有新图的公开画板及其最新图片，默认 1 张 |
| `GET /api/v1/boards` | 公开画板列表 |
| `GET /api/v1/boards/{id}` | 画板信息和最新一张图 |
| `GET /api/v1/boards/{id}/images` | 图片序列，支持时间范围、排序、数量和翻页 |

```bash
curl "http://localhost:8080/api/v1/latest?limit=5"
```

参数、字段和示例见站点的 `/docs` 页面（首页页脚也有入口）。

图片地址按请求所用的域名生成。若经 HTTPS 反向代理访问却得到 `http://` 开头的地址，请检查 `trusted_proxies` 是否包含代理的地址。

## 配置与维护

- 配置样例：[deploy/compose/config.example.yaml](./deploy/compose/config.example.yaml)。`schedule` 控制默认抓取频率，也可在管理后台为画板单独设置。
- 从旧版单画板升级时，若旧 `config.yaml` 仍含 `magma.url` / `magma.cookie`，新版首次启动会自动迁移：地址成为「默认画板」的地址，Cookie 成为共享 Cookie。迁移后这两项不再使用，可从 `config.yaml` 中删除。
- 镜像默认使用 `latest`；可在 `deploy/compose/.env` 中设置 `MAGMA_VIEWER_TAG` 固定版本。
- Linux systemd 部署见下方「Linux systemd 部署」；备份与恢复见下方「备份与恢复」；反向代理配置说明见 [deploy/nginx/README.md](./deploy/nginx/README.md)。
- 部署到公网时，应配置 HTTPS 反向代理并根据实际网络设置 `trusted_proxies`；妥善保护管理员密码和 Cookie。

### 搜索引擎收录

- 首页、公开画板页和 `/docs` 会由服务端输出 `<title>`、`<meta name="description">`、`<link rel="canonical">` 以及 Open Graph / Twitter 分享卡片；首页和公开画板页还会输出 JSON-LD 结构化数据。
- 应用内置生成 `/robots.txt` 与 `/sitemap.xml`（仅包含首页、`/docs` 及多画板时的公开画板地址）。
- 站点图标：`/favicon.ico`（16/32/48）、`/favicon-96x96.png`、`/favicon.svg` 和 `/apple-touch-icon.png`（180×180），满足 Google（48 的倍数）以及 Bing、百度（根目录 `favicon.ico`）等搜索引擎的要求。
- 管理后台（`/admin`）、JSON API（`/api/*`）、下载接口（`/download/*`）以及健康检查端点默认附带 `X-Robots-Tag: noindex`，不会被搜索引擎收录。
- 隐藏画板会自动输出 `noindex` 且不会出现在 `/sitemap.xml` 中。
- 站点绑定多个域名或可通过裸 IP 访问时，建议在 `config.yaml` 中配置 `seo.base_url`（例如 `https://viewer.example.com`），以固定 canonical、分享卡片和 sitemap 中的绝对地址。
- 若完全不希望站点被搜索引擎收录，可在 `config.yaml` 中设置 `seo.noindex: true`：所有页面和响应都会附带 `noindex, nofollow`，`/sitemap.xml` 返回 404；`/robots.txt` 不再列出 Sitemap 且保持允许抓取（仅屏蔽 `/download/`），以便搜索引擎读取 `noindex` 并移除已收录页面。

### Linux systemd 部署

从 release 安装。脚本会自行下载 release、校验 SHA-256，并安装或升级 systemd 服务：

```bash
curl -fsSLO https://github.com/MR-MonkeyRay/magma-viewer/releases/latest/download/install.sh
sudo bash install.sh
```

`sudo bash install.sh --help` 列出可用选项，例如 `--version`。

- 配置文件：`/etc/magma-viewer/config.yaml`。首次安装时会随机生成管理员密码和 session secret。
- 数据目录：`/var/lib/magma-viewer/images`。
- 安装后，按快速开始的步骤在 `/admin` 中新建画板、保存 Cookie、测试抓取并开启自动抓取。

### 备份与恢复

- 备份整个数据目录（含隐藏目录）和配置文件；各画板下的 `.thumbs/` 和 `.state/tmp/` 会自动重建，可排除。
- 备份前停止服务，或使用文件系统快照，避免 `.state/boards.json` 与图片、归档包不一致。
- `config.yaml` 以及 `.state/cookie.json`、`boards/<画板ID>/.state/board-cookie.json` 含密码或 Cookie，备份文件应仅属主可读（`0600`）并妥善保管。
- 恢复时先停止服务；若目标数据目录已有旧数据，先重命名移走，再将同一份备份中的 `.state/`、`boards/`、`archives/` 和配置文件一起放回。启动后在 `/admin` 中核对各画板图片数量。

Docker Compose（在仓库根目录执行），备份：

```bash
BACKUP="$HOME/magma-viewer-backup-$(date +%Y%m%d-%H%M%S).tar.gz" &&
docker compose -f deploy/compose/docker-compose.yml stop &&
(umask 077 && sudo tar --exclude='.thumbs' --exclude='.state/tmp' \
  -czf - -C deploy/compose config.yaml images > "$BACKUP"); rc=$?
docker compose -f deploy/compose/docker-compose.yml start && [ "$rc" -eq 0 ]
```

Docker Compose 恢复（将 `BACKUP` 改为实际备份文件）：

```bash
BACKUP=/path/to/magma-viewer-backup.tar.gz &&
docker compose -f deploy/compose/docker-compose.yml stop &&
sudo tar -xzpf "$BACKUP" -C deploy/compose &&
docker compose -f deploy/compose/docker-compose.yml up -d
```

Linux systemd（新机器先执行 `sudo bash install.sh --no-start`，恢复后改用 `systemctl enable --now` 启动），备份：

```bash
BACKUP="$HOME/magma-viewer-backup-$(date +%Y%m%d-%H%M%S).tar.gz" &&
sudo systemctl stop magma-viewer.service &&
(umask 077 && sudo tar --exclude='.thumbs' --exclude='.state/tmp' \
  -czf - -C / etc/magma-viewer/config.yaml var/lib/magma-viewer/images > "$BACKUP"); rc=$?
sudo systemctl start magma-viewer.service && [ "$rc" -eq 0 ]
```

Linux systemd 恢复（将 `BACKUP` 改为实际备份文件）：

```bash
BACKUP=/path/to/magma-viewer-backup.tar.gz &&
sudo systemctl stop magma-viewer.service &&
sudo tar -xzpf "$BACKUP" -C / &&
sudo chown root:magma-viewer /etc/magma-viewer/config.yaml &&
sudo chmod 0640 /etc/magma-viewer/config.yaml &&
sudo chown -R magma-viewer:magma-viewer /var/lib/magma-viewer/images &&
sudo chmod 0750 /var/lib/magma-viewer/images &&
sudo systemctl start magma-viewer.service
```

## 许可证

[GNU General Public License v3](./LICENSE)
