# 🍏 MOZUI-SL: 极致 macOS 风格 Serverless 短链接系统

基于 **Cloudflare Workers + KV + Hono/React** 构建的现代化短链接生成与管理系统。纯 Serverless 架构，零服务器成本，毫秒级全球访问速度，纯正 macOS 毛玻璃美学交互。

---

## 🚀 在线部署

本系统已部署于 Cloudflare Workers：

**入口地址：** `https://mozui-sl.86756610.workers.dev`

---

## ✨ 核心功能

### 🎨 界面与体验
- **纯血 macOS UI**：全站高斯模糊（Glassmorphism）卡片设计，毛玻璃质感，定制级丝滑 Toast 提示弹窗
- **每日随机壁纸背景**：首页/控制台背景自动加载每日高清壁纸（Bing 图源，经自建 `random.mozuiapp.com` 随机图 API 分发）

### 🔗 短链接生成
- 粘贴长链接一键生成短链，支持**自定义后缀**（slug）
- **SHA-256 双向智能去重**：重复提交相同长链自动返回已存在的短链，避免浪费
- **阅后即焚（TTL）**：支持 1 小时 / 1 天 / 7 天有效期，到期后数据物理级销毁
- **浏览器书签插件**：书签栏一键将当前网页转为短链（Bookmarklet）

### 📊 访问统计
- 每条短链精确记录**跳转次数**
- 在短链末尾加 `+` 号即可查看该短链的统计页（目标链接、累计跳转次数）
- 限时链接显示**秒级动态倒计时**

### 🎛️ 管理员面板（总控台）
- 卡片网格大盘展示全部短链
- 实时搜索过滤、翻页
- 查看/编辑/删除短链
- 一键**动态白名单**当前 IP（免限流）
- 修改后台密码
- 限时链接实时倒计时展示

### 🛡️ 防滥用机制
- **IP 速率限制**：自动识别真实访客 IP（cf-connecting-ip），默认每 IP 每天最多生成 10 条短链
- **双向白名单**：`WHITELIST_IPS` 环境变量静态配置 + 后台一键动态授权
- 自定义后缀占用检测

---

## 🔐 如何进入管理员面板

> ⚠️ **这是本系统最重要的一步，请务必记住：**

1. 打开部署地址：`https://mozui-sl.86756610.workers.dev`
2. 在地址栏**末尾**追加 `/admin+?pwd=你的密码`，例如：

```
https://mozui-sl.86756610.workers.dev/admin+?pwd=admin888*
```

3. 回车即可进入总控台。

### 密码说明
| 情况 | 密码 |
|------|------|
| 首次部署（未配置环境变量） | 默认密码 `admin888*` |
| 配置了 `ADMIN_PWD_DEFAULT` 环境变量 | 使用你设置的密码 |
| 在后台修改过密码 | 使用新密码（修改后 `ADMIN_PWD_DEFAULT` 不再生效） |

> 💡 修改密码：进入总控台后，点击右上角「修改密码」即可永久更改（保存在 KV 中）。

---

## 📖 使用说明

### 1. 生成短链接
- 打开首页 → 粘贴长链接 → 可选填自定义后缀 / 有效期 → 点击生成
- 生成的短链自动复制到剪贴板，同时显示二维码

### 2. 查看访问统计
- 在任意短链末尾加 `+` 号访问即可，如：`https://你的域名/abc123+`

### 3. 书签一键生成（Bookmarklet）
在浏览器书签栏新建书签，URL 填入（把 `t.mozui.cn` 换成你的域名）：

```javascript
javascript:void(window.open('https://t.mozui.cn/?url='+encodeURIComponent(location.href)));
```

浏览任意网页时点击该书签，自动跳转到系统并填入当前网页链接。

---

## ☁️ 部署指南

### 方式一：免编译单文件版（推荐新手）

系统已打包为单文件 `worker/worker.js`（含全部功能，无需 Node 环境）：

1. **创建 KV 命名空间**：Cloudflare 控制台 → 存储和数据库 → KV → 创建命名空间（如 `mozui-links`），记下 ID
2. **创建 Worker**：Workers 和 Pages → 创建 Worker → 编辑代码 → 将 `worker/worker.js` 全部代码覆盖粘贴 → 部署
3. **绑定 KV**：Worker 设置 → 变量和机密 → KV 命名空间绑定 → 变量名严格填写 `KV`，选择刚才的命名空间
4. **（可选）环境变量**：
   - `ADMIN_PWD_DEFAULT`：后台默认密码（不填默认 `admin888*`）
   - `WHITELIST_IPS`：免限流 IP 白名单，逗号分隔
5. 访问 `你的域名/admin+?pwd=密码` 进入总控台

### 方式二：Wrangler CLI 部署（适合开发者）

```bash
# 1. 安装依赖
pnpm install

# 2. 配置 wrangler.jsonc
#    - name: 你的 Worker 名称
#    - main: worker/worker.js（单文件版）或 worker/index.ts（TS 版）
#    - kv_namespaces[0].id: 你的 KV 命名空间 ID

# 3. 部署
CLOUDFLARE_API_TOKEN=你的token pnpm run deploy
```

---

## ⚙️ 环境变量

| 变量名 | 必填 | 默认值 | 说明 |
|--------|------|--------|------|
| `KV` | ✅ | - | KV 命名空间绑定（变量名必须为大写 `KV`） |
| `ADMIN_PWD_DEFAULT` | 否 | `admin888*` | 管理员面板默认密码 |
| `WHITELIST_IPS` | 否 | 空 | 免限流 IP 白名单，逗号分隔 |

---

## 🖼️ 随机壁纸 API

系统背景图使用自建随机图服务：`https://random.mozuiapp.com/?day=random`

- 每日更新 Bing 高清壁纸
- 返回 302 重定向到当日壁纸原图
- 前端通过 `?timestamp=` 参数防缓存，每次刷新加载新图

---

## 🛠️ 技术栈

- **运行时**：Cloudflare Workers（边缘计算）
- **存储**：Cloudflare KV
- **后端框架**：Hono.js
- **前端**：React + Vite + TypeScript
- **样式**：纯 CSS Glassmorphism（macOS 风格）
- **部署**：Wrangler CLI / Dashboard 直接粘贴

---

## 📄 License

MIT © [missyouling](https://github.com/missyouling)
