# 部署与开发指南（Cloudflare Workers + D1 版）

本分支（`dev_cf`）把 draw.io 的存储后端做成了 **Cloudflare Worker + D1**，并让**同一个 Worker 同时托管整个前端静态资源**，所以只需要部署一个 Worker，页面和 API 同源，无需 Nginx，也无需单独的服务器。

```
浏览器
  └── https://<worker>.<子域>.workers.dev
        ├── /home.html、/login.html、/index.html、/js/*  →  Worker 静态资源（../src/main/webapp）
        └── /api/*                                        →  Worker（D1 数据库，登录鉴权）
```

代码位置（相对仓库根目录）：

| 路径 | 说明 |
|---|---|
| `cloudflare/src/worker.js` | Worker 入口：`/api/*` 路由 + 鉴权 + 静态资源兜底 + `/` 跳转到 `/home.html` |
| `cloudflare/migrations/001_init.sql` | `diagram` 表（文件元数据 + XML + 缩略图） |
| `cloudflare/migrations/002_users.sql` | `users`、`sessions` 表 + 默认管理员账号 |
| `cloudflare/scripts/hash-password.js` | 生成密码哈希（修改/新增用户用） |
| `cloudflare/wrangler.toml` | Worker 配置（D1 绑定、静态资源目录、路由行为） |
| `src/main/webapp/home.html` + `js/home/*` | ProcessOn 风格文件列表首页（含退出登录） |
| `src/main/webapp/login.html` + `js/home/login.js` | 登录页 |
| `src/main/webapp/js/diagramly/CloudClient.js`、`CloudFile.js` | draw.io 存储通道（`#N<id>`，401 时跳登录页） |
| `.github/workflows/deploy-cloudflare.yml` | GitHub Actions 自动部署（可选） |

## 默认账号

| 用户名 | 密码 |
|---|---|
| `admin` | `admin123456` |

由 `migrations/002_users.sql` 写入（密码以 PBKDF2-SHA256 哈希存储）。**部署后请立即修改密码**：登录后首页右上角有「修改密码」；管理员还有「用户管理」可新增用户、禁用/启用账号、重置密码（见下文「账号管理」）。

---

## 一、本地开发调试

前置：Node.js 18+（推荐 22）。wrangler 是 `cloudflare/` 下的 devDependency，**所有 npm/wrangler 命令必须在 `cloudflare` 子目录执行**（仓库根目录没有 package.json，在根目录跑 `npm ci` 会报 EUSAGE）。

> Windows PowerShell 5.1 不支持 `&&` 连接命令，多步命令请逐行执行；`npm run xxx` 脚本内部由 cmd.exe 执行，不受影响。

```powershell
cd d:\code\github\drawio\cloudflare

npm ci                       # 首次
npm run db:migrate:local     # 应用本地 D1 的表结构/初始数据（migrations 目录）
npm run dev                  # http://127.0.0.1:8787
```

浏览器打开 `http://127.0.0.1:8787/` → 自动跳到登录页 → 用 `admin / admin123456` 登录 → 进入文件列表首页。

- 本地 D1 数据保存在 `cloudflare/.wrangler/state/`（已 gitignore），删掉该目录再跑 `db:migrate:local` 即可重置。
- 修改 `worker.js` 后 wrangler dev 会自动热重载；修改前端 `js/home/*` 刷新即可。
- 如果修改了 `src/main/webapp/js/diagramly/*` 源码，需要重新打包 `app.min.js`（见下文「前端打包」），或者临时给编辑器 URL 加 `&dev=1`。

---

## 二、首次部署（手动）

以下命令都在 `d:\code\github\drawio\cloudflare` 目录执行。

### 1. 登录 Cloudflare

```powershell
npx wrangler login
```

终端会打印一条 `https://dash.cloudflare.com/oauth2/auth?...` 链接并尝试打开默认浏览器。如果打开的是 Chrome，把链接**复制到 Edge 打开**即可。授权成功后终端会有成功提示。验证：

```powershell
npx wrangler whoami
```

### 2. 创建 D1 数据库

```powershell
npx wrangler d1 create drawio
```

把输出里的 `database_id` 填到 `cloudflare/wrangler.toml`，替换掉 `REPLACE_WITH_D1_DATABASE_ID`：

```toml
[[d1_databases]]
binding = "DB"
database_name = "drawio"
database_id = "这里填你拿到的 id"
```

> `database_id` 不是密钥，可以提交进 git（CI 自动部署需要它）。

### 3. 应用数据库迁移（建表 + 默认用户）

```powershell
npm run db:migrate:remote
```

等价于 `npx wrangler d1 migrations apply drawio --remote`：按文件名顺序执行 `cloudflare/migrations/` 下**尚未执行过**的 SQL，并把执行记录存到 D1 的 `d1_migrations` 表（以后新增迁移只需再次运行这一条命令）。

现有迁移：

| 文件 | 内容 |
|---|---|
| `001_init.sql` | `diagram` 表 |
| `002_users.sql` | `users`、`sessions` 表 + 默认管理员 `admin / admin123456` |
| `003_user_disabled.sql` | `users.disabled` 字段（用于禁用账号） |

> 之前已部署过旧版、用 `d1 execute --file` 手动建过表的库也可以直接运行 `npm run db:migrate:remote`：001/002 的 SQL 是幂等的（`IF NOT EXISTS` / `INSERT OR IGNORE`），会先执行（无副作用）并补上记录，然后执行新增的 003。

确认表和默认用户已存在：

```powershell
npx wrangler d1 execute drawio --remote --command="SELECT username, role, disabled FROM users"
```

应看到 `admin`。

### 4. 部署 Worker（同时上传前端静态资源）

```powershell
npx wrangler deploy
```

首次会打包上传 `src/worker.js` + `../src/main/webapp` 全部静态资源（约 3300 个文件 / 144MB，需要一两分钟）。成功后输出访问地址：

```
https://drawio-cloud.<你的子域>.workers.dev
```

### 5. 验证

1. 打开 `https://<地址>/` → 跳转到 `/login.html`（未登录）
2. 用 `admin / admin123456` 登录 → 进入 `/home.html` 文件列表
3. 点「+ 新建图表」→ 进入编辑器 `index.html?cloud=1&splash=0&home=0#N<id>`
4. 画一个图形，等 1~2 秒自动保存（Network 里能看到 `PUT /api/files/<id>`），刷新后内容仍在
5. 返回首页（浏览器后退）能看到该文件；右上角显示用户名和「退出登录」
6. `https://<地址>/api/health` 返回 `{"ok":true,"db":"up"}`
7. 未登录直接访问编辑器链接会被重定向到登录页，登录后自动回到原文件

排查：`npx wrangler tail` 实时看 Worker 日志；`npx wrangler d1 execute drawio --remote --command="SELECT id,name,version,owner_id FROM diagram"` 看数据。

---

## 三、账号管理

登录后，首页右上角有「修改密码」「退出登录」；管理员还会多一个「用户管理」按钮。

### 修改自己的密码

首页右上角 →「修改密码」→ 填原密码、新密码（至少 6 位）、确认新密码 →「保存」。修改成功后该账号的**其他登录会话会被注销**，当前会话保留。

### 用户管理（仅管理员）

首页右上角 →「用户管理」：

- **新增用户**：填用户名（2-32 位、不含空白）、初始密码（至少 6 位）、角色（普通用户 / 管理员）→「创建」
- **禁用 / 启用**：点用户行的「禁用」或「启用」。禁用后该用户已登录的会话立即失效，再登录会提示「账号已被禁用，请联系管理员」
- **重置密码**：点「重置密码」，输入新密码（至少 6 位）；重置后该用户所有会话失效，需用新密码重新登录
- 限制：不能禁用自己的账号、不能修改自己的角色；至少保留一个可用的管理员

### 忘记管理员密码 / 命令行兜底

1. 生成新密码哈希：

```powershell
cd d:\code\github\drawio\cloudflare
node scripts/hash-password.js "你的新密码"
```

输出一行：`pbkdf2_sha256$100000$<盐>$<哈希>`。

2. 新建临时 SQL 文件（如 `update-password.sql`），把哈希原样粘贴：

```sql
UPDATE users SET password_hash='pbkdf2_sha256$100000$粘贴生成的整段', disabled=0 WHERE username='admin';
```

3. 执行并删除临时文件：

```powershell
npx wrangler d1 execute drawio --remote --file=./update-password.sql
Remove-Item .\update-password.sql
```

> 不建议直接在 PowerShell 命令行的 `--command` 里拼接含 `$` 的哈希，PowerShell 会做变量展开导致字符串被破坏。

### 角色与数据隔离

- 角色：`admin`（管理员，可管理用户）、`user`（普通用户）。
- 每个用户只能看到/修改自己创建的图表（按 `owner_id` 隔离）。

### 登录机制简述

- 登录成功后 Worker 签发随机 session token，写入 HttpOnly Cookie `drawio_session`（SameSite=Lax，HTTPS 下带 Secure，有效期 30 天），D1 `sessions` 表只保存 token 的 SHA-256。
- `/api/files*` 全部要求登录，未登录返回 401；前端首页和编辑器（`CloudClient.js`）收到 401 会跳到 `/login.html?redirect=<原地址>`，登录后跳回。
- 账号被禁用（`users.disabled = 1`）时登录返回 403，已签发的会话也失效。
- 退登录：`POST /api/auth/logout`，删除 session 并清除 Cookie。

---

## 四、日常更新

| 改动内容 | 操作 |
|---|---|
| 只改后端 `cloudflare/src/worker.js` | `cd cloudflare` → `npx wrangler deploy` |
| 改前端 `js/home/*`、`home.html`、`login.html` | 直接 `npx wrangler deploy`（静态资源随 deploy 上传） |
| 改 `js/diagramly/*` 源码（含 `CloudClient.js`、`CloudFile.js`、`App.js` 等） | 先重新打包 `app.min.js`，再 `npx wrangler deploy` |
| 加/改表结构 | 新增 `cloudflare/migrations/00X_xxx.sql`，执行 `npm run db:migrate:remote`（= `npx wrangler d1 migrations apply drawio --remote`，只会执行新增的迁移） |

### 前端打包（改 `js/diagramly` 源码后执行）

```powershell
$env:ANT_OPTS = '-Dfile.encoding=UTF-8'
& 'D:\soft\apache\apache-ant-1.10.18\bin\ant.bat' -f D:\code\github\drawio\etc\build\build.xml app
```

产物：`src/main/webapp/js/app.min.js`（以及 `extensions.min.js`、`orgchart.min.js`、`viewer*.min.js`）。需要 JDK 8 + Ant。

---

## 五、自动部署（GitHub Actions 或 Cloudflare Workers Builds）

**可以实现**，两种方式任选其一。代码里已经准备好 GitHub Actions 工作流，选 Actions 时基本开箱即用。

### 前提

把本仓库推送到你自己的 GitHub fork（本地 `origin` 已指向你的 fork，官方仓库为 `upstream`），确认 `dev_cf` 分支已推送。`cloudflare/wrangler.toml` 里已填好真实的 `database_id` 并提交。

### 方式 A：GitHub Actions（已提供 `.github/workflows/deploy-cloudflare.yml`）

工作流行为：推送到 `dev_cf` 且改动涉及 `cloudflare/**` 或 `src/main/webapp/**` 时自动执行（也支持在 Actions 页面手动 `workflow_dispatch`）：

1. `npm ci` 安装 wrangler
2. `npx wrangler d1 migrations apply drawio --remote`：自动应用新增的数据库迁移（幂等，已执行过的会跳过）
3. `npx wrangler deploy` 部署 Worker + 静态资源

需要配置两个仓库 Secret（GitHub 仓库 → Settings → Secrets and variables → Actions → New repository secret）：

| Secret | 获取方式 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare Dashboard → My Profile → API Tokens → Create Token：用 **Edit Cloudflare Workers** 模板；确认权限包含 `Workers Scripts:Edit`、`D1:Edit`、`Account Settings:Read`（缺 D1 可自建自定义 Token 勾选） |
| `CLOUDFLARE_ACCOUNT_ID` | 运行 `npx wrangler whoami` 输出里的 Account ID，或 Dashboard URL 中的 32 位字符 |

配置完随便改一下 `cloudflare/` 下文件提交推送，或在 Actions 里手动 Run workflow 验证。

> 注意：GitHub Actions 跑在前端产物之上——如果改了 `js/diagramly/*` 源码，必须先在本地 `ant app` 重新打包并提交 `app.min.js`，否则 Actions 部署的是旧包（工作流里不做 Ant 打包，因为要装 JDK + Ant 较慢）。

### 方式 B：Cloudflare Workers Builds（Cloudflare 自动感知 git 提交）

先完成前面「首次部署（手动）」的第 2、3 步：`d1 create` 拿到 `database_id` 填进 `wrangler.toml`，并执行过 `npm run db:migrate:remote`。**把填好 `database_id` 的 `wrangler.toml` 提交并推送到 GitHub**（否则线上拉到的还是占位符 `REPLACE_WITH_D1_DATABASE_ID`，构建会失败）。

Cloudflare Dashboard → Workers & Pages → Create → Workers →「Connect to Git」→ 选择你的 GitHub 仓库和分支 `dev_cf`，然后填写：

| 配置项 | 填写 |
|---|---|
| Root directory（高级设置） | `cloudflare` |
| Build command | `npm ci` |
| Deploy command | `npx wrangler deploy`（保持默认） |

要点：

- **Root directory 必须填 `cloudflare`**，否则构建在仓库根目录执行 `npm ci`，会报 `can only install with an existing package-lock.json`（仓库根目录没有 package.json）。
- Build command 只留 `npm ci`，不要把 `d1 execute` 等迁移命令拼进 Build command：建表/默认用户只需在首次部署前手动执行一次即可（SQL 幂等，重复执行也没问题，但构建环境里跑 `wrangler d1 execute --remote` 不保证有对应权限）。
- 保存后，每次推送到 `dev_cf`（改动 `cloudflare/**` 或 `src/main/webapp/**`）Cloudflare 自动构建并部署。
- 注意：Workers Builds 同样不做 Ant 打包，改过 `js/diagramly/*` 源码的话请先在本地 `ant app` 重新打包并提交 `app.min.js`。

- 初始化数据：
```shell
cd D:\code\github\drawio\cloudflare
npm run db:migrate:remote      # 应用 migrations（已执行过的会自动跳过）
```
---

## 六、自定义域名与访问加固

- 绑定域名：Cloudflare Dashboard → Workers & Pages → `drawio-cloud` → Settings → Domains & Routes → Add custom domain（域名需托管在 Cloudflare）。
- 额外访问保护：Zero Trust（Cloudflare Access）可给 Worker 或自定义域名加邮箱/一次性验证码策略（免费版 50 人内）。
- 部署在 `*.workers.dev` 时建议尽快改掉默认密码。
- 免费额度提示：D1 免费版每天有限额的读/写行数，个人使用足够；超大 XML（MB 级）可能受 D1 单行/参数大小限制，以后可把内容放 R2、D1 只存元数据。

---

## 七、API 一览（全部为同源 JSON）

| 方法 & 路径 | 说明 | 是否需登录 |
|---|---|---|
| `GET /api/health` | `{ok:true, db:'up'}` | 否 |
| `POST /api/auth/login` | `{username, password}` → 设置 Cookie `drawio_session` | 否 |
| `POST /api/auth/logout` | 退出并清除 Cookie | 否 |
| `GET /api/auth/me` | 当前登录用户 `{user}`；未登录 401 | 是 |
| `POST /api/auth/change-password` | 修改自己的密码 `{oldPassword, newPassword}` | 是 |
| `GET /api/users` | 用户列表 | 是（管理员） |
| `POST /api/users` | 新增用户 `{username, password, role?}` | 是（管理员） |
| `PATCH /api/users/:id` | 禁用/启用 `{disabled}`、重置密码 `{password}`、改角色 `{role}` | 是（管理员） |
| `GET /api/files?q=&trash=1&page=&pageSize=` | 文件列表（按当前用户隔离） | 是 |
| `POST /api/files` | 新建 `{name?, xml?}` → `{id, version, ...}` | 是 |
| `GET /api/files/:id` | 获取 `{id, name, xml, version, ...}` | 是 |
| `PUT /api/files/:id` | 保存 `{xml, version, name?, overwrite?}`；版本不符返回 409 | 是 |
| `PATCH /api/files/:id` | 重命名/移动 `{name?, folderId?}` | 是 |
| `DELETE /api/files/:id` | 软删到回收站；`?hard=1` 彻底删除 | 是 |
| `POST /api/files/:id/restore` | 从回收站恢复 | 是 |
| `PUT /api/files/:id/thumbnail` | 上传缩略图（原始图片 body） | 是 |
| `GET /api/files/:id/thumbnail` | 读取缩略图 | 是 |

---

## 八、故障排查

| 现象 | 原因与处理 |
|---|---|
| 打开网址 500 / `no such table` | 远程 D1 没建表：执行 `npm run db:migrate:remote` |
| 登录提示「用户名或密码错误」 | 默认账号 `admin / admin123456` 没写入：执行 `002_users.sql` 并检查 `SELECT username FROM users` |
| 首页跳登录后死循环 | 确认 Cookie 没被拦截（使用 HTTPS 或 localhost；跨域嵌入/三方 Cookie 拦截会影响 Cookie 发送） |
| `wrangler deploy` 报未登录 | 重新 `npx wrangler login`；CI 里检查 secrets |
| 旧版数据登录后看不到 | 旧数据 `owner_id` 为空：`UPDATE diagram SET owner_id='c9fe3b23-1abe-4cda-966d-7e140be92626' WHERE owner_id IS NULL;`（把归属给 admin） |
| 部署后页面还是旧代码 | 确认 `app.min.js` 已重新打包并提交，或清浏览器缓存后硬刷新 |
| 登录提示「账号已被禁用」 | 管理员在首页「用户管理」中启用；或执行 SQL：`UPDATE users SET disabled=0 WHERE username='用户名'` |
| 升级后老库报 `no such column: disabled` | 没跑新迁移：执行 `npm run db:migrate:remote`（会只执行 003） |

---

## 九、MySQL 版在哪里

MySQL 版后端在本地 `d:/code/github/drawio-server`（Express + mysql2），对应分支 `dev_guoqiang261229`（已提交：`Add MySQL cloud storage channel...`）。`dev_cf` 分支从它切出，包含同样的前端通道 + 新增的登录页，后端换成了 Cloudflare 版；两边互不影响，想回到 MySQL 版直接切回 `dev_guoqiang261229`。
