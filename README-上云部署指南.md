# 碳基工作台 · 云端轻量化版（Antigravity Apps 测试版）

参考本地「碳基工作台」拆分出的纯云端轻量化 Web 版本，剥离了本地桌面文件扫描、本机 Codex/Claude CLI 调度和 macOS 常驻进程，保留最适合跨设备访问的核心闭环：

1. **今日待办与实测记录**：按北京时间记录当日待办、5 要素实测记录（目标/卡点/改动/结果/局限，自动去重）与近 90 天已验证首页曝光进度条。
2. **推文草稿与 AI 腔实时检测**：内置与本地 `workbench.py` 同源的 AI 黑名单词与结构腔规则，支持状态切换与一键复制。
3. **每日复盘与单帖数据**：记录「明天改什么」、补充原帖链接、单帖 24h/72h 展示与收藏（自动计算千展收藏并标记 `> 8` 脉冲）。
4. **情报抓帖（FxTwitter 只读）**：纯服务端 HTTP 只读抓帖，不碰 X 网页、无需 Cookie，抓完一键归档。

支持双模式自动切换：
- **本地预览模式**：默认无环境变量时自动落盘到 `data/local-store.json`，免登录即可跑通全部流程。
- **云端模式（Cloud Run）**：部署到 Antigravity Apps 并注入 Firebase 配置后，自动切换为 **Cloud Firestore** 持久化 + **Firebase Auth（Google Sign-In）** 登录鉴权（可选 `OWNER_EMAIL` 锁定仅本人访问）。

---

## 验收步骤 1：先在本地跑通主流程

在终端进入本目录并启动：

```bash
cd "/Users/heyou/Desktop/X账号运营/碳基工作台-云端轻量化版"
npm install
npm start
```

浏览器打开 `http://127.0.0.1:8080`，按顺序点一遍：
1. 在「今日待办与实测」新增一条待办并勾选、更新侧边栏曝光数字。
2. 在「推文草稿与 AI 腔」输入一条含「本质上」或超 140 字的短帖，看 AI 腔警示是否触发，保存后点一键复制。
3. 在「每日复盘与数据」记一条 24h 单帖数据（如展示 `3000`、收藏 `30`），确认千展收藏显示 `10` 且亮起 `脉冲 >8`。
4. **刷新浏览器页面**，确认刚录入的数据全部留住。

---

## 验收步骤 2：通过 Antigravity Apps 发布到 `.cloud.run`

> 前提：使用订阅了 **Google AI Pro** 或 **Google AI Ultra** 的**个人 Google 账号**（免费 Starter Tier 要求该账号无当前/历史付费 Cloud Billing，且在支持地区）。

### 方式 A（推荐）：推到 GitHub 后在 Remote Agents 一键部署

1. 在 GitHub 建一个私有仓库（例如 `carbon-workbench-cloud`），把本目录推上去：
   ```bash
   cd "/Users/heyou/Desktop/X账号运营/碳基工作台-云端轻量化版"
   git init
   git add .
   git commit -m "feat: carbon workbench cloud lite"
   git branch -M main
   git remote add origin https://github.com/<你的用户名>/carbon-workbench-cloud.git
   git push -u origin main
   ```
2. 打开 [antigravity.google.com](https://antigravity.google.com)（或在 **Antigravity 桌面 App** 把运行环境从 `This Computer` 切到 `Remote`）。
3. 挂载刚刚的 GitHub 仓库（或直接把本目录打包上传为项目资源）。
4. 复制下面这段提示词直接发送：

```text
请把当前仓库里的 Node.js 应用（碳基工作台云端轻量化版，无 Dockerfile，已监听 0.0.0.0:${PORT:-8080}）部署到 Google Cloud Starter Tier 的 Cloud Run，并配置好以下内容：
1. 启用 Cloud Firestore，并部署仓库根目录的 firestore.rules（仅允许已登录用户读写 users/{uid} 下的数据）。
2. 创建或复用 Firebase Web App，启用 Firebase Authentication 的 Google Sign-In，并把 Cloud Run 环境变量注入 FIREBASE_API_KEY、FIREBASE_AUTH_DOMAIN、FIREBASE_PROJECT_ID、FIREBASE_APP_ID 和 STORAGE_MODE=firestore（同时可设置 OWNER_EMAIL 为我当前登录的 Google 邮箱，锁定为本人专用）。
3. 帮我映射一个可用的自定义 .cloud.run 域名（例如 carbon-desk-test.cloud.run，如被占用请给 2 个备选），并把该 .cloud.run 域名加入到 Firebase Auth 的 Authorized Domains。
4. 部署完成后帮我验证 /api/health 返回 storageMode=firestore 且 authEnabled=true，再把最终可打开的 .cloud.run 链接发给我。
```

5. 聊天里弹出 **Connect Google Cloud: Antigravity Apps** 卡片时，点连接并用同一个个人 Google 账号授权、确认条款即可等待返回 `.cloud.run` 链接。

---

## 验收步骤 3：换一台设备打开 `.cloud.run` 链接验收

1. 用手机或另一台电脑的浏览器打开 Antigravity 返回的 `https://<你的子域名>.cloud.run`。
2. 确认先弹出 **「使用 Google 账号登录」** 门禁页，点登录后正常进入工作台，且左下角显示 **Cloud Firestore 已连接**。
3. 新增一条待办或草稿，**强制刷新一次页面**（再回到原电脑刷新一次），确认数据仍在且两端一致。
4. （可选）用浏览器无痕窗口不登录直接访问 `/api/state`，确认返回 `401`，证明公网地址不会裸奔泄露你的运营数据。
