# 🍏 MOZUI-SL: 极致 macOS 风格 Serverless 短链接系统

基于 Cloudflare Workers + KV 数据库 + React 构建的现代化短链接生成与管理系统。纯 Serverless 架构，零服务器成本，拥有毫秒级的全球访问速度与纯正的 macOS 毛玻璃美学交互。

## ✨ 核心特性

- 🎨 **纯血 macOS UI**：全站高斯模糊（Glassmorphism）卡片设计，定制级丝滑 Toast 提示弹窗。
- ⚡ **极致性能**：依托 Cloudflare 边缘节点，单页应用极速响应，Metadata 闪电拉取数据。
- 🎛️ **隐秘总控台**：自带 `/admin+` 上帝视角看板，支持卡片网格大盘、实时搜索过滤、无文字图标翻页。
- 🛡️ **工业级防滥用**：
  - **双向智能去重**：SHA-256 长链加密匹配，重复提交瞬间拦截并自动写入剪贴板。
  * **IP 速率限制**：自动识别真实访客 IP，默认限制每日 10 次生成，防止恶意脚本刷爆。
  * **动态白名单**：站长可在后台一键隐式授权当前网络，获得无限生成特权。
- ⏳ **阅后即焚 (TTL)**：支持设置 1小时 / 1天 / 7天有效期，到期后全球节点物理级销毁。
- 📊 **实时统计**：精确记录每一次跳转，并在大盘提供限时链接的秒级动态倒计时。

## 🚀 极简部署 (免编译)

如果你不想折腾本地 Node.js 环境，可以直接使用打包好的单文件进行部署：

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，创建一个 **KV 命名空间**。
2. 创建一个 **Worker**，将本仓库提供的最终合并版 `worker.js` 代码全部复制并覆盖到网页编辑器中。
3. 在 Worker 的 **Settings (设置) -> Variables** 中：
   * 绑定 KV 命名空间，变量名必须严格填写为 **\`KV\`**。
   * 添加环境变量 \`ADMIN_PWD_DEFAULT\`（后台默认密码，默认 admin888*）。
   * 添加环境变量 \`WHITELIST_IPS\`（免限流白名单 IP，多个用逗号隔开）。
4. 部署完成！访问 \`/admin+?pwd=你的密码\` 即可进入后台。

## 🛠️ 本地开发与全栈部署

如果你想二次开发本系统（前端 Vite + React，后端 Hono.js）：

\`\`\`bash
# 1. 安装依赖
pnpm install

# 2. 本地调试前端
pnpm run dev

# 3. 编译前端资源
pnpm exec vite build

# 4. 发布到 Cloudflare (需提前配置好 wrangler 和 API Token)
pnpm run deploy
\`\`\`

## 📄 开源协议

本项目基于 MIT 协议开源。欢迎 Star ⭐️ 和 Fork！
