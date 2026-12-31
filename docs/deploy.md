# 部署与配置

| 方式 | 适合谁 | 文档存在哪里 |
| --- | --- | --- |
| [本机运行](#本机运行) | 自己在一台电脑上使用 | 本机目录 |
| [静态网站](#静态网站) | 每个人用自己的浏览器和密钥 | 各自的浏览器 |
| [自托管服务器](#自托管服务器) | 多台设备共用，或公开给别人阅读 | 服务器目录 |

三种方式都要先在仓库根目录安装依赖并构建：

```bash
npm ci
npm run build
```

## 本机运行

```bash
npm run serve -- --local
```

打开 `http://127.0.0.1:8787/`。启动前请确认没有设置 `ADMIN_KEY`。

这个模式没有密码，只监听 `127.0.0.1`，能使用这台电脑的人都可以编辑文档。**不要用反向代理或隧道把它暴露到公网。**

文档默认保存在 `~/.local/share/return-zero/documents`。升级时，如果只有旧目录 `~/.local/share/sidelearn/preview/documents` 存在，程序会继续使用它，不会搬动文件。可以用 `RABBITHOLE_DIR` 指定其他目录。不要和公开网站共用同一个目录。

## 静态网站

把 `web/dist` 发布到任意静态托管服务，并将文档地址都指向 `index.html`。

如果托管服务支持 `_redirects` 和 `_headers`，可以运行 `npm run build:publish`。它会在本地生成 `publish/` 目录，包含路由、缓存规则和许可文件，不会自动上传。

每个浏览器各自保存文档和密钥。导入网页时由浏览器直接读取，对方网站不允许跨域访问就会失败。

## 自托管服务器

一台能运行 Node.js 的小型云主机就够了。让服务只监听本机地址，再用带 HTTPS 的反向代理对外提供访问。

> [!WARNING]
> 所有能访问网站的人都能阅读整个文档库，包括问题、笔记、回答和其中引用的代码。网站会要求搜索引擎不要收录，但这不能阻止别人访问。

参照仓库根目录的 `.env.example` 准备环境变量，再启动服务。程序不会自动读取 `.env` 文件，需要由 systemd、容器或 shell 载入。

```bash
npm run serve
```

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `ADMIN_KEY` | 必填 | 初始管理密钥，至少 12 个字符。设置密码后也要妥善保存，不要更换。 |
| `PORT` | `8787` | 监听端口。 |
| `HOST` | `127.0.0.1` | 监听地址。使用反向代理时保持默认值。 |
| `RABBITHOLE_DIR` | `~/.rabbithole` | 文档、附件、用量和模型配置的保存目录。 |
| `LLM_BASE_URL` | OpenRouter | 兼容 OpenAI 的接口地址。 |
| `LLM_API_KEY` | 无 | 站点模型的密钥。没有密钥或模型时，站点模型不可用，文档仍可阅读。 |
| `LLM_MODEL` | 无 | 站点默认模型。 |
| `LLM_TRANSCRIBE_MODEL` | 同 `LLM_MODEL` | 用于识别 PDF 页面的模型。 |
| `DAILY_LLM_LIMIT` | `200` | 站点模型每天最多调用多少次。 |
| `USAGE_TZ` | `UTC` | 按哪个时区的零点重置每日次数。 |
| `AGENT_TOKEN` | 无 | 给助手使用的令牌，至少 32 个字符，不能和 `ADMIN_KEY` 相同。不设置时，[MCP 入口](#mcp-入口)关闭。 |
| `XREAD_URL`、`XREAD_TOKEN` | 无 | 通常都留空。只有自建了 [X 帖子备用接口](#x-帖子备用接口)时才一起填写。 |

`FETCH_ALLOW_PRIVATE_ADDRESSES` 只供测试使用，会允许服务器访问内网地址，部署时不要设置。

启用 `NODE_USE_ENV_PROXY=1` 时，经过代理的网页和图片由代理解析域名，服务器无法锁定最终连接的地址，请在代理端也禁止访问内网。

### 管理员与访客

| | 访客 | 解锁后的管理员 |
| --- | --- | --- |
| 阅读、搜索全部文档 | 可以 | 可以 |
| 编辑、导入、删除 | 不可以 | 可以 |
| 使用站点模型 | 不可以 | 可以 |
| 使用自己的模型密钥提问 | 可以，回答只留在自己的浏览器 | 可以，回答保存到公开文档库 |

管理员解锁后，浏览器会在 `localStorage` 里记住凭据，重新锁定即可清除。同一地址在 10 分钟内输错 5 次会被暂时拒绝。

服务器优先用 `CF-Connecting-IP` 识别访客地址，没有这个请求头时使用连接地址。如果没有经过 Cloudflare，请在反向代理里删除访客自带的 `CF-Connecting-IP`，否则可能被用来绕过次数限制。此时所有访客会被当作同一个地址。

### 修改或找回密码

用初始密钥解锁后，可以在服务器设置里修改管理密码，长度为 12 到 256 个字符。保存后，初始密钥不能再解锁网站，其他设备上的登录也会失效。

忘记密码时，在服务器上操作：

1. 停止服务，备份数据目录。
2. 将数据目录里的 `server/admin-password.json` 移到别处。
3. 把 `ADMIN_KEY` 换成新的私密值，再启动服务。
4. 用新的密钥解锁，重新设置密码。

### 站点模型

环境变量是默认配置。管理员也可以在网页的服务器设置里填写另一套，保存后立即生效，并优先于环境变量。这份配置写在数据目录的 `llm-config.json` 中，**里面包含模型密钥**。

- 测试连接不会保存配置，保存配置也不会检查能否连通。
- 密钥留空表示沿用已保存的密钥。
- 选择**恢复为环境变量**会删除 `llm-config.json`。
- 公网接口必须使用 HTTPS，并且不能指向内网地址。`localhost` 等本机地址可以使用 HTTP。

管理员和访客都可以改用当前浏览器自己的模型。这时浏览器直接请求模型服务，不占用站点次数，密钥也不会发给 Return Zero 服务器。

### MCP 入口

设置 `AGENT_TOKEN` 后，支持 MCP 的助手可以连接 `/mcp`，查找、阅读和整理画布，不用为画布写专门的代码。

持有令牌的助手可以修改或删除画布里的任何文档。请只把令牌交给你信任的助手。

- 传输方式是 Streamable HTTP，无状态，只接受 `POST`，返回 JSON。
- 每个请求都要带上 `Authorization: Bearer <AGENT_TOKEN>`。没有设置令牌时返回 404，令牌不对时返回 401。
- 请让助手使用网站的公开 HTTPS 地址连接。返回的画布链接沿用助手连接时的地址，反向代理需要传递 `Host` 和 `X-Forwarded-Proto`，Caddy 默认会传。
- 助手的等待上限建议设为 120 秒。导入链接最长 110 秒，其他工具很快。

| 工具 | 类型 | 作用 |
| --- | --- | --- |
| `find_cards` | 只读 | 查找卡片，新的在前 |
| `read_document` | 只读 | 文档目录，或一张卡片的全文 |
| `list_versions` | 只读 | 列出旧版本 |
| `import_link` | 写入 | 按链接保存原文 |
| `create_document` | 写入 | 新建文档 |
| `add_card` | 写入 | 给已有文档加一张卡片 |
| `update_document`、`update_card` | 破坏性 | 修改标题、标签或正文 |
| `delete_document`、`delete_card` | 破坏性 | 删除文档，或卡片和它的分支 |
| `restore_version` | 破坏性 | 恢复旧版本 |

使用规则写在各个工具的说明里，助手会自动读到。

**改动前会核对。** 加卡片、修改和删除都要带上目标现在的标题和 `version`，恢复旧版本要带上旧版本的标题和文档现在的 `version`。任何一项对不上就不执行。`version` 只随标题、标签、正文、问题和分支变化，打开或移动卡片不会改变它。

助手修改或删除文档前，服务器会把旧版本和附件保存在数据目录的 `server/agent-backups`，不会自动清理。

**`import_link` 读不全就不保存。导入的全文会对外公开。**

- 普通网页由服务器直接读取。每篇最多保存 40 张图片，每张不超过 5 MB，合计不超过 30 MB。没能保存的图片保留原地址。
- X 帖子和长文章先用 FxTwitter 读取，长文章的配图按普通网页的规则保存。读不全时再用可选的 xread。xread 的内容不含图片，文末会注明。
- 网站拒绝访问、没有正文，或链接是 PDF 时，改由 Jina Reader 代读。需要登录或付费的网页不会代读。
- 这些链接会发给 FxTwitter 或 Jina，请不要导入私密链接。
- 同一链接只保存一篇。删除后可以重新导入，会得到一篇新文档，原来那篇仍能恢复。

### X 帖子备用接口

这里的 xread 是你自己运行的小型 HTTP 服务，不是同名的开源项目。日常使用不需要它。只有 FxTwitter 读取失败或读不全时，`import_link` 才会向它请求纯文字。

- 填写服务的 HTTP 或 HTTPS 基地址和令牌。请求为 `GET {XREAD_URL}/tweet/{帖子数字 ID}`，带 `Authorization: Bearer {XREAD_TOKEN}` 和 `Accept: application/json`。
- 服务须在 12 秒内直接返回 2xx 和 `Content-Type: application/json`，不接受重定向，响应体最多 5 MiB。最小示例：

```json
{"author":"name","truncated":false,"meta":{"incomplete":[]},"quoted":[],
 "posts":[{"created_at":"2026-01-01T00:00:00Z","text":"帖子正文"}]}
```

示例中的字段都必填。`posts` 至少有一条，且不能全是空白正文。每条可另带 `article_title`；`quoted` 是引用帖对象数组，每条可带 `author` 和 `text`。这三个可选字段都是字符串，也可为 `null`。只有 `truncated` 为 `false`，且 `meta.incomplete` 字符串数组为空或每项都以 `quote_` 开头时，才算读到全文。

### 备份

备份包括文档、附件、助手改动前的旧版本，也可能包含密码校验信息和模型密钥。请按私密文件保管，并定期加密复制到另一台机器。**同一块磁盘上的备份不能防止整机丢失。**

以下示例适用于装有 systemd 和 `flock` 的 Linux 主机。用 root 把 `scripts/server/` 下的两个脚本安装到 `/usr/local/lib/return-zero/`，设为可执行；把同目录的 service 和 timer 文件复制到 `/etc/systemd/system/`。脚本和配置由 root 管理，放在应用目录之外。准备只允许 root 读写的 `/etc/return-zero/operations.env`，每行一个设置：

```ini
RABBITHOLE_DIR=/var/lib/return-zero
BACKUP_DIR=/var/backups/return-zero
BACKUP_KEEP=14
APP_DIR=/opt/return-zero
SERVICE=return-zero.service
SERVICE_USER=return-zero
REPO_URL=<不含凭据的仓库地址>
HEALTH_URL=http://127.0.0.1:8787/api/status
```

按实际情况修改。数据目录要与应用服务的设置一致，备份目录要独立于数据目录。只做备份时填前三项即可，不需要管理员密码或模型密钥。

```sh
systemctl daemon-reload
systemctl start return-zero-backup.service
systemctl enable --now return-zero-backup.timer
```

脚本先检查压缩包并逐一解析顶层 JSON，成功后才替换当天的备份（`return-zero-YYYYMMDD.tar.gz`，按 UTC 日期命名，权限 0600），默认保留最近 14 天有备份的日期。上传暂存目录不备份。在线备份期间各文件可能来自不同时间，要得到完全一致的副本请先停服。

在网页中删除文档后，10 秒内可以撤销，期间需要保持页面打开并处于解锁状态。

### 更新

应用服务应以普通用户运行，工作目录为 `APP_DIR`，启动命令指向该目录下的 `bin/web-server.js`。在服务的 `[Service]` 中设置 `TimeoutStopSec=150s`，然后执行 `systemctl daemon-reload`。收到停止信号后，服务器不再接收新请求，最多等 120 秒让正在处理的请求完成。再次发送停止信号会立即退出。

应用目录的上级目录由 root 管理，数据和备份都放在应用目录外。确认服务用户能运行 Git、Node.js 和 npm，主机装有 curl 和 GNU tar。将下面的占位符换成已审核的 40 位提交哈希，通过 systemd 启动，断开 SSH 也不会中断：

```sh
systemd-run --unit=return-zero-update --collect -p EnvironmentFile=/etc/return-zero/operations.env /usr/local/lib/return-zero/deploy.sh <提交哈希>
journalctl -fu return-zero-update
```

脚本以服务用户构建，用临时数据在本机试跑，再停服、备份、切换目录并检查 `/api/status` 的 `version`。看到 `RESULT ok` 才算成功。停服后失败会尝试恢复原目录并重启，看到 `RESULT failed` 请检查服务状态和日志。

最近一次构建和试跑的日志在 `${APP_DIR}.deploy.log`，仅 root 可读写。断电后再次运行脚本时，如果应用目录缺失，脚本会从 `${APP_DIR}.deploy/live` 恢复旧版并启动服务。如果两份都在，脚本会停下，请先核对版本并保留可用的副本。

### 回滚

把更新命令末尾的提交哈希换成 `rollback`，即可切回保留的上一版。上一版需要有构建版本文件。回滚只换程序，不会恢复旧数据。

### 恢复数据

1. 停止应用和备份定时器，确认没有备份或更新正在运行。把现有数据目录改名保留。
2. 新建空的数据目录，用 `tar -xzf 备份文件 -C 数据目录` 解包，确认文档和附件齐全，目录及文件归服务用户所有。
3. 启动服务，检查文档、附件和解锁功能，确认无误后再启动定时器。

## 数据与隐私

- **提问会发送内容**：问题、选中的文字、附近的原文和相关卡片会发给你选择的模型服务。搜索、整理画布和放置引用不会调用模型。
- **本地源码需要确认**：读取本地项目后，只有你确认过的片段才会发送。已经写进画布的代码，可能随后续提问再次发送。
- **密钥不会进入文档**：`.rabbithole` 文件和离线 HTML 都不包含模型密钥。
- **导出文件可能含有私人内容**：两种文件都可能带有原文、问题和笔记，分享前请检查。离线 HTML 会去掉个人状态，但不会去掉卡片内容。
- **访客的修改留在本地**：访客自己的编辑和回答只保存在他的浏览器里，可以在设置中清除。
- **服务器会代为读取网页**：导入链接时由服务器访问对方网站，内网和云主机元数据地址会被拒绝。
- **旧版本打不开新格式时会直接提示**：程序不会截断或改写它不认识的数据。
