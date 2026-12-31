# Return Zero

> 学有所成，一无所获。`return 0;`

一块用来读文章、论文和源码的个人知识画布。读到不懂的地方，选中那句话提问，回答会在原文旁边展开成一张卡片。你可以继续追问，也可以随时点回原句。问过的内容都留在文档库里，以后还能搜到、引用。

界面支持中文和英文，使用你自己的模型密钥，可以在本机运行，也可以自己部署。

*An AI knowledge canvas for reading articles, papers and code. Ask about any passage and keep every answer next to its source.*

![双栏阅读器左侧标出条件请求，右侧展示 304 的解释和对照表](docs/images/reader.png)

[快速开始](#快速开始) · [功能说明](docs/features.md) · [部署与配置](docs/deploy.md) · [参与开发](CONTRIBUTING.md)

## 比 Rabbithole 多了什么

Return Zero 基于 [Rabbithole](https://github.com/shlokkhemani/rabbithole) 二次开发。划词提问、分支画布、双栏阅读和 PDF 支持来自原版，这个版本主要增加了：

- **全库检索**：搜索所有文档的正文、问题和标签，也可以直接向整个知识库提问，再从回答跳到来源卡片。
- **跨文档引用**：把另一篇文章或以前的一张回答放到当前画布上对照，也可以选两张卡片让 AI 比较。
- **中文长文阅读**：提供中文字体和排版设置、章节目录、PDF 书签，代码、宽表格和公式可以单独展开。
- **源码导读**：读取公开的 GitHub 仓库或本地目录，回答标注文件和行号。发送本地源码前会先让你确认。
- **局部整理**：可以只排列一个分支，保持当前的阅读倍率，也可以撤销。
- **自托管文档库**：在多台设备上读同一套资料，管理员可以编辑，访客只能阅读。

原版可以在网页端复用 Claude Code 或 Codex 的登录订阅，这个版本**移除了该功能**。如果你主要靠它接入模型，建议使用原版。

![知识图谱中，网络协议标签连接 QUIC 和 TLS 文档，悬停可以看到曾经问过的「1-RTT 怎么做到」](docs/images/library.png)

## 快速开始

需要 Git 和 Node.js 22 或更高版本，推荐使用 Node.js 22 或 24。

```bash
git clone --depth 1 https://github.com/hbxtzhn/return-zero.git
cd return-zero
npm ci
npm run build
npm run serve -- --local
```

打开 [http://127.0.0.1:8787/](http://127.0.0.1:8787/)。

**先看示例，不需要密钥。** 点击「新建文档 → 打开文件」，导入仓库里的 [HTTP 缓存示例](docs/examples/http-cache.rabbithole)，按 `Shift + 1` 查看全图，再点「条件请求」看分支怎样展开。

**向 AI 提问。** 打开「设置 → 模型」，选择「当前浏览器自用模型」，填写 OpenRouter 或兼容 OpenAI 的接口、密钥和模型。接口需要允许浏览器跨域访问。

> [!WARNING]
> `--local` 模式没有密码，只适合在自己的电脑上使用，请勿通过反向代理或隧道暴露到公网。公开部署请看[部署与配置](docs/deploy.md#自托管服务器)。

![浏览器缓存原文与围绕它左右排列的四张问题卡](docs/images/canvas.png)

## 数据存在哪里

| 运行方式 | 文档位置 | 谁能看到 |
| --- | --- | --- |
| 本机 `--local` | 默认在 `~/.local/share/return-zero/documents`，可用 `RABBITHOLE_DIR` 修改。升级时见[本机运行](docs/deploy.md#本机运行) | 能使用这台电脑的人 |
| 静态网站 | 当前浏览器，清理网站数据会一并删除 | 当前浏览器的使用者 |
| 自托管服务器 | 服务器上的数据目录 | **所有能访问网站的人都能阅读**，管理员可以编辑 |

提问时，相关原文和卡片会发送给你选择的模型服务。文档可以导出为 `.rabbithole` 备份，也可以导出为离线 HTML。两种文件都可能包含原文和笔记，分享前请检查。更多说明见[数据与隐私](docs/deploy.md#数据与隐私)。

## 在 Claude Code 或 Codex 中使用

完成上面的安装后，把路径换成你的克隆目录，执行对应的一条命令，再重新打开会话。

```bash
claude mcp add rabbithole -- node "/path/to/return-zero/bin/mcp-server.js"
codex mcp add rabbithole -- node "/path/to/return-zero/bin/mcp-server.js"
```

MCP 服务名和 `.rabbithole` 文件格式沿用原版，方便兼容已有资料。

## 致谢与许可

感谢 Shlok Khemani 开源 [Rabbithole](https://github.com/shlokkhemani/rabbithole)。本项目沿用 [MIT 许可](LICENSE)并保留原作者署名，字体、图标等资源的许可见[第三方声明](THIRD_PARTY_NOTICES.md)。
