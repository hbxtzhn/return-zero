# 参与 Return Zero 开发

欢迎提交问题、文档修正和代码改进。报告问题时请附上复现步骤、预期结果、实际结果、浏览器版本和部署方式。请使用脱敏示例，勿上传密钥、个人文档或私有项目源码。

## 产品原则

新功能和界面改动请先符合这三条：

- **阅读优先**：正文是主角，其他功能不要打断阅读。
- **界面克制简洁**：只放必要的内容，同一个功能不重复设置入口。
- **支持中英文**：新增的界面文字要同时提供中文和英文，并检查两种语言的排版。

## 运行开发副本

需要 Node.js 22 或更高版本，推荐使用 Node.js 22 或 24。

```bash
git clone https://github.com/hbxtzhn/return-zero.git
cd return-zero
npm ci
npm run build
npm run serve -- --local
```

打开 [127.0.0.1:8787](http://127.0.0.1:8787/)。本机模式没有密码，请留空 `ADMIN_KEY`，也不要通过代理转发。测试导入和删除时，请用 `RABBITHOLE_DIR` 指定单独的目录。

## 代码结构

项目使用 JavaScript ES 模块。画布和阅读器显示的是同一组文档节点，每个分支都记录上级节点和选区位置。

| 目录 | 职责 |
| --- | --- |
| `src/core` | Markdown、文档结构、事件处理、导入和导出 |
| `src/ui` | 画布、阅读器和控件，离线快照也使用它 |
| `src/web` | 网页版的文档库、知识图谱、源码导读和模型接入 |
| `src/server` | 自托管服务的存储、权限、网页读取和模型转发 |
| `src/node` | MCP 服务和本机存储 |
| `src/design` | 样式和设计变量 |

修改文件格式、存储、HTTP 接口或 MCP 协议前，请看[兼容性约定](docs/compatibility.md)。修改界面前，请看[设计规范](docs/design-system.md)。

## 验证改动

```bash
npm run build
npm run check:static
npm run check:docs
```

首次运行浏览器测试前，执行 `npx playwright install chromium firefox webkit`。可以只运行一个测试，例如 `node test/e2e/reading-tools.test.mjs`，也可以用 `npm test` 跑完整检查。

选择能观察到问题的最小一层来写测试：

| 目录 | 保护什么 |
| --- | --- |
| `test/contracts` | 文件格式、协议、权限边界和存储 |
| `test/integration` | 跨模块的完整能力 |
| `test/e2e` | 真实浏览器中的操作、焦点和无障碍 |
| `test/performance` | 体积和耗时上限 |
| `test/packaging` | 全新安装和启动 |

- 修复缺陷时，请加入能复现原问题的测试。
- 每个测试文件的第一行用 `@protects` 写明它保护什么。
- 浏览器测试优先检查用户能看到的结果，少依赖内部 DOM 结构。
- 性能和打包测试要等浏览器测试结束后再运行，它们会重新构建共用文件。

## 提交改动

提交前运行 `git diff --check`。请勿提交构建产物、浏览器跟踪记录或测试截图。

拉取请求中请说明用户能感受到的变化、实际运行的检查和还没有覆盖的场景。界面调整可以附上使用示例数据的前后截图。

请保留 `.rabbithole` 文件格式、MCP 工具名和原作者署名。MCP 的标准输出只能写协议消息，日志写到标准错误。修改离线导出后，请确认文件断网时仍能打开。

GitHub Actions 只运行检查，不会自动部署网站或发布 npm 包。
