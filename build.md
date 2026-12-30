# 构建文档（前端 / 后端 / 产物 / 部署）

适用分支：`dev_guoqiang261229`（Node + MySQL + Nginx 版）。Cloudflare 版（`dev_cf`）的差异见文末第七节。
部署的详细步骤见同目录 `deploy.md`，本文聚焦「怎么构建、产物在哪、怎么拿产物部署」。

---

## 一、仓库结构速览

```
drawio/
├── src/main/webapp/            ← 前端（整个目录就是静态部署产物）
│   ├── home.html               首页（文件列表）
│   ├── login.html              登录页
│   ├── index.html              编辑器入口
│   ├── js/home/                首页/登录页脚本与样式（home.js、home.css、login.js）
│   ├── js/diagramly/           编辑器业务源码（App.js、CloudClient.js、CloudFile.js …）
│   ├── js/app.min.js           前端打包产物（由 js/diagramly 等源码构建）
│   └── js/*.min.js             其它打包产物（见第四节）
├── server/                     ← 后端源码（Node/Express + mysql2，无需编译）
│   ├── src/                    index.js、config.js、db.js、auth.js、schema.js、routes/*
│   ├── scripts/hash-password.js
│   ├── package.json / package-lock.json
│   └── node_modules/           npm ci 生成（不提交 git）
├── etc/build/                  ← 前端构建脚本
│   ├── build.xml               Ant 构建定义（目标：merge / extensions / app / atlas / integrate / all）
│   ├── build.properties        路径配置（war.dir、jscompiler 等）
│   └── compiler.jar            Google Closure Compiler
├── deploy.md                   部署文档（MySQL + Nginx）
└── build.md                    本文档
```

---

## 二、构建环境

| 工具 | 版本 | 用途 | 必需场景 |
|---|---|---|---|
| JDK | 8+（本机 Corretto 1.8） | 运行 Ant / Closure Compiler | 重新打包前端 `*.min.js` |
| Apache Ant | 1.10.x（本机 `D:\soft\apache\apache-ant-1.10.18`） | 执行 `etc/build/build.xml` | 重新打包前端 |
| Node.js | 18+（推荐 22；本机 v24） | 运行后端、`npm ci` | 后端依赖安装 / 运行 |
| npm | 随 Node | 安装后端依赖 | 后端 |
| MySQL | 8.x | 数据库 | 后端运行 |
| Nginx | 任意稳定版 | 静态托管 + 反代 | 生产部署 |

> Ant 未加入 PATH 时用全路径调用即可（见下文命令）。Windows PowerShell 5.1 不支持 `&&`，多步命令请逐行执行。

---

## 三、前端构建

前端分两类改动，**是否需要构建不同**：

| 改动文件 | 是否需要构建 | 说明 |
|---|---|---|
| `home.html`、`login.html`、`js/home/home.css`、`js/home/home.js`、`js/home/login.js` | **不需要** | 普通静态文件，Nginx 直接读取，改完刷新浏览器即可 |
| `js/diagramly/*.js`（`App.js`、`Devel.js`、`CloudClient.js`、`CloudFile.js`、`EditorUi.js` 等） | **需要** | 这些源码由 Closure Compiler 合并压缩进 `js/app.min.js`（以及 viewer 等产物） |

### 3.1 开发期免构建调试（可选）

在本地调试 `js/diagramly` 源码时，可以给编辑器地址加 `&dev=1`，页面会直接加载 `js/diagramly/*.js` 原文件而不走 `app.min.js`：

```
http://localhost:8080/index.html?dev=1&cloud=1&splash=0&home=0#N<文件id>
```

正式环境不要带 `dev=1`（要加载 200 多个脚本，慢）。

### 3.2 正式构建命令（Windows PowerShell）

```powershell
# 每次构建前必须设置 UTF-8，否则 merge 阶段拼接 shapes.js 含 emoji 会报错
$env:ANT_OPTS = '-Dfile.encoding=UTF-8'
$env:ANT_HOME = 'D:\soft\apache\apache-ant-1.10.18'

# 在 etc/build 目录执行（build.properties 用相对路径）
cd D:\code\github\drawio\etc\build
& "$env:ANT_HOME\bin\ant.bat" app
```

Linux / macOS：

```bash
export ANT_OPTS='-Dfile.encoding=UTF-8'
cd /opt/drawio/etc/build
ant app
```

- 目标 `app` 会自动依赖执行 `release-check → merge → extensions → app` 全过程，耗时约 1.5–2 分钟。
- 构建成功输出：`BUILD SUCCESSFUL`，最后各步 `0 error(s), 0 warning(s)`。
- Windows 下 Ant 不在 PATH 时可直接调用 `D:\soft\apache\apache-ant-1.10.18\bin\ant.bat`。

### 3.3 构建产物（在哪）

全部输出在 **`src/main/webapp/js/`**，文件名带 `.min.js`，是**直接提交进 git** 的（服务器部署时不用再构建）：

| 产物 | 说明 |
|---|---|
| `js/app.min.js` | **主编辑器应用包**（含 App.js、CloudClient.js、CloudFile.js、CloudFile 缩略图上传等所有 `js/diagramly` 代码），约 12.5MB |
| `js/viewer.min.js`、`js/viewer-static.min.js` | 只读查看器 / 内嵌图形数据的查看器，各约 8–9MB |
| `js/extensions.min.js` | 导入导出扩展（VSDX、Mermaid、PlantUML、GraphML、OrgChart 等），约 4.8MB |
| `js/orgchart.min.js` | 组织架构图布局库，约 0.5MB |
| `js/shapes-14-6-5.min.js` | 图形库（由 `shapes/`、`stencils/` 下 JS 合并压缩），约 1.5MB |
| `js/stencils.min.js` | 模具库（公开仓库没有 stencil XML 源，保留仓库自带文件，不重新生成） |

其它说明：

- 构建过程会在仓库根目录临时生成 `build/shapes.js`，结束时自动删除（`merge` 目标末尾 `delete dir=.../build`），无需手工清理。
- `etc/build/` 下的 `.tmp*.js`、`grapheditor.min.js` 等临时文件也会在构建结束时自动删除。
- `git status` 里应只看到上面这些 `*.min.js` 的修改（以及你改的源码）。

### 3.4 验证构建结果

```powershell
# 确认新代码已进入产物（示例：CloudClient）
Select-String -Path .\src\main\webapp\js\app.min.js -Pattern 'CloudClient' -SimpleMatch | Measure-Object | Select-Object -ExpandProperty Count
# 或 bash:
grep -c CloudClient src/main/webapp/js/app.min.js
```

然后用 `?dev=1` 不带的正常地址访问首页 → 新建/编辑/保存，确认功能正常。

### 3.5 只改了 `js/home/*` 时

不需要 Ant。直接刷新浏览器（Nginx 是 `Cache-Control: no-cache`，本地后端也是 no-cache）。

---

## 四、后端构建（无需编译）

`server/` 是纯 CommonJS 的 Node 项目，没有 TypeScript/打包步骤。所谓「构建」只有两步：

### 4.1 安装依赖

```powershell
cd D:\code\github\drawio\server
npm ci                # 按 package-lock.json 精确安装（生产可加 --omit=dev）
node --check src/index.js        # 可选：语法检查
```

- 依赖只有 `express`、`mysql2` 两个。
- 安装结果：`server/node_modules/`（约 80 个包，**不提交 git**，`.gitignore` 已忽略 `node_modules`）。
- `npm ci` 必须在 `server/` 目录执行（根目录没有 package.json，会报 EUSAGE）。

### 4.2 数据库初始化（运行时步骤）

```powershell
# 本地默认连接 127.0.0.1:3306 root/root@123456 库 drawio；可用环境变量覆盖
npm run init-db
```

- 读取 `server/src/schema.js`，在 MySQL 中创建库 `drawio` 及表：`diagram`（图表 + 缩略图）、`folder`（文件夹）、`users`、`sessions`，并写入默认管理员 `admin / admin123456`。
- 全部语句幂等（`CREATE TABLE IF NOT EXISTS` / `INSERT IGNORE` / 已存在库跳过 `CREATE DATABASE`），可每次升级重复执行。

### 4.3 启动

```powershell
npm start            # 或 npm run dev（文件变化自动重启）
# 默认 http://localhost:8080 ，同时托管 src/main/webapp 静态文件；正式部署用 systemd/pm2/NSSM 常驻
```

后端环境变量（生产必配）：`PORT`、`DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`、`WEBAPP_DIR`，详见 `server/src/config.js`。

---

## 五、构建结果总览（交付给部署的产物）

| 产物 | 位置 | 大小/形态 | 生成方式 |
|---|---|---|---|
| 前端静态站点 | `src/main/webapp/` 整个目录 | 约 3300 个文件 / 144MB，其中 `js/*.min.js` 约 69MB | 已随 git 提交；改了 `js/diagramly` 后用 `ant app` 重建 |
| 后端代码 | `server/`（不含 `node_modules`） | 十几个 JS 文件 | 直接来自 git |
| 后端依赖 | `server/node_modules/` | 约 81 个包 | 在目标机器执行 `npm ci --omit=dev` |
| 数据库结构 | MySQL `drawio` 库 4 张表 | 运行时数据 | 执行 `npm run init-db` |

没有独立的 `dist/` 目录：**`src/main/webapp/` 和 `server/` 就是全部产物**。

---

## 六、如何部署（两种方式）

完整步骤（含 Nginx 配置、systemd 单元、HTTPS 证书、备份）见 `deploy.md`，这里只给最小路径。

### 方式 A：服务器直接从 git 拉取（推荐）

```bash
sudo apt install -y nginx mysql-server git curl
# Node 22（nodesource）...
sudo mkdir -p /opt/drawio && cd /opt/drawio
git clone -b dev_guoqiang261229 https://github.com/heihei180/drawio.git drawio
cd drawio/server
npm ci --omit=dev
DB_HOST=127.0.0.1 DB_USER=drawio DB_PASSWORD='强密码' npm run init-db
# 配 /etc/drawio/server.env + systemd 启动 drawio-server
# Nginx：root /opt/drawio/src/main/webapp；location /api/ → proxy_pass http://127.0.0.1:8080
```

### 方式 B：本地构建后上传产物（服务器不能连 git 时）

```powershell
# 1) 本地确保前端已构建（如需）：ant app
# 2) 打包前端产物（整个 webapp 目录）
tar -czf drawio-webapp.tar.gz -C D:\code\github\drawio\src\main\webapp .
# PowerShell 等价：Compress-Archive -Path D:\code\github\drawio\src\main\webapp -DestinationPath drawio-webapp.zip
# 3) 打包后端源码（不要带 node_modules）
tar -czf drawio-server.tar.gz -C D:\code\github\drawio --exclude node_modules server
```

上传到服务器后：

```bash
sudo mkdir -p /opt/drawio/src/main && cd /opt/drawio
tar -xzf drawio-webapp.tar.gz -C src/main/webapp
tar -xzf drawio-server.tar.gz
cd server && npm ci --omit=dev
DB_HOST=127.0.0.1 DB_USER=drawio DB_PASSWORD='强密码' npm run init-db
# 之后同方式 A：配 env + systemd + Nginx
```

### 部署后快速验收

```bash
curl http://127.0.0.1:8080/api/health     # 后端：{"ok":true,"db":"up"}
curl -I https://draw.example.com/home.html # Nginx 静态：200
```
浏览器打开域名 → 跳登录页 → `admin / admin123456` 登录 → 改密 → 建文件夹/图表、编辑自动保存、列表出现预览图、文件夹内刷新不跳回根目录。

---

## 七、Cloudflare 版（`dev_cf` 分支）的构建差异

`dev_cf` 分支的后端在 `cloudflare/`（Workers + D1，同样是 JS 无需编译），前端仍是同一套 `src/main/webapp`：

```powershell
# 前端：同上（改 js/diagramly 后 ant app）
# 后端依赖（wrangler）
cd cloudflare
npm ci

# 本地调试
npm run db:migrate:local     # 本地 D1 应用 migrations
npm run dev                  # http://127.0.0.1:8787

# 部署（无需自己的服务器）
npx wrangler deploy          # 打包 src/worker.js + 上传 ../src/main/webapp 静态资源 + 绑定 ../drawio 的 D1
# 表结构迁移（wrangler d1 migrations apply）
npx wrangler d1 migrations apply drawio --remote
```

Cloudflare 版的完整部署说明见该分支下的 `deploy.md`（含 Workers Builds / GitHub Actions 自动部署）。

---

## 八、常见构建问题

| 现象 | 原因与处理 |
|---|---|
| `[JSC_READ_ERROR] Cannot read file ../../build/shapes.js` / UTF-8 错误 | 没设置编码：`$env:ANT_OPTS='-Dfile.encoding=UTF-8'` 后重试 |
| `ant` 不是内部或外部命令 | 未加入 PATH：使用全路径 `D:\soft\apache\apache-ant-1.10.18\bin\ant.bat` |
| `npm ci` 报 `EUSAGE ... package-lock.json` | 在仓库根目录执行了：先 `cd server`（或 Cloudflare 版的 `cd cloudflare`） |
| `npm ci` 报 `EPERM: unlink ... esbuild.exe` | 之前 `wrangler dev` 进程残留占用：关闭 dev 窗口或 `Get-Process esbuild,workerd \| Stop-Process -Force` |
| PowerShell 报 `标记“&&”不是此版本中的有效语句分隔符` | PowerShell 5.1 不支持 `&&`，逐行执行或用 `;`（仅 `npm run xxx` 脚本内部由 cmd 执行） |
| 构建后 `git diff` 出现一大坨 `*.min.js` | 正常：这些是提交进仓库的产物；若只想改源码未构建，可 `git checkout -- src/main/webapp/js/*.min.js` 还原（但别忘线上需要重新构建） |
| 改了 `js/diagramly` 但页面没变化 | 忘记 `ant app` 重新打包/没提交 `app.min.js`，或浏览器缓存（Ctrl+F5） |
| `BUILD FAILED` 在 `release-check` | 看 `etc/build/release-check.js` 输出的具体信息（通常是 bundle 间版本/脚本校验失败，重新完整执行 `ant app`） |

---

## 九、CI 从零构建（云效 Codeup Flow 等流水线）

流水线不知道本次提交改了哪里，所以采用**每次全量重建**：不管改的是 `js/diagramly`、`js/home` 还是 `server/`，都重新跑一遍前端打包 + 后端依赖安装，统一出一个可部署产物。仓库已提供现成脚本与构建镜像定义。

### 9.1 相关文件

| 文件 | 作用 |
|---|---|
| `scripts/ci-build.sh` | 一键全量构建脚本（校验工具 → `ant app` 重建全部前端包 → `server` 生产依赖 + 语法检查 → 打包产物） |
| `ci/Dockerfile.build` | 构建环境镜像：Node 22 + JDK 8（Temurin）+ Apache Ant，已设 `ANT_OPTS=-Dfile.encoding=UTF-8` |
| `release/drawio-release.tar.gz` | 构建产物（已加入 `.gitignore`，不提交） |

### 9.2 构建脚本做了什么

```bash
bash scripts/ci-build.sh
```

依次执行：

1. 检查 `node`、`npm`、`ant`、`java`（Ant 走 `ANT_HOME/bin/ant` 或 PATH），打印版本
2. 设置 `ANT_OPTS=-Dfile.encoding=UTF-8`，在 `etc/build` 执行 `ant app`（依赖 `release-check → merge → extensions → app`，约 1.5–2 分钟），并校验 `app.min.js`、`viewer*.min.js`、`extensions.min.js`、`orgchart.min.js`、`shapes-14-6-5.min.js` 等产物非空
3. `cd server && npm ci --omit=dev` 安装生产依赖，`node --check` 检查全部后端 JS
4. `tar -czf release/drawio-release.tar.gz src/main/webapp server`（含 `server/node_modules`，约 50MB）

> 说明：公开仓库没有 stencil XML 源，`stencils.min.js` 不会重新生成、沿用仓库自带文件（上游设计如此）；`integrate.min.js` 同理只在存在对应构建步骤时才更新。其余 `.min.js` 均为全量重建。

### 9.3 构建环境镜像

`ci/Dockerfile.build` 已定义好全部依赖（Node 22 + JDK 8 + Ant），推送到镜像仓库（如阿里云容器镜像服务 ACR）后，在云效流水线「构建」步骤选中该镜像即可，无需每次安装 JDK/Ant：

```bash
docker build -f ci/Dockerfile.build -t <你的ACR>/drawio-build:latest .
docker push <你的ACR>/drawio-build:latest
```

如果流水线只能用云效自带 Node 镜像，可在构建前加一段 shell 临时安装：

```bash
apt-get update && apt-get install -y --no-install-recommends openjdk-8-jdk-headless ant \
  || apt-get install -y --no-install-recommends default-jdk ant
# 或者下载 Ant 二进制包解压后 export ANT_HOME=...
```

（官方 `node:22-bookworm` 等较新发行版没有 openjdk-8 包，所以**推荐用 `ci/Dockerfile.build` 自定义镜像**，稳定且快。）

### 9.4 云效 Codeup Flow 流水线配置示例

**1）流水线源**

- 仓库：Codeup 里的 `drawio` 仓库（本分支）
- 分支：`dev_guoqiang261229`（或你的发布分支）
- 触发：代码提交 / 合并请求（任意文件改动都会全量重建，无需路径过滤）

**2）构建步骤**（镜像选 `ci/Dockerfile.build` 构建出的 `drawio-build`，或自带 Node 镜像 + 上面的安装命令）

```bash
bash scripts/ci-build.sh
```

产物目录/文件：`release/drawio-release.tar.gz`（在流水线「构建物/制品」里上报 `release/drawio-release.tar.gz` 供部署步骤下载）。

**3）部署步骤**（云效「主机部署」组件，先把目标 ECS 加入主机组；敏感信息放流水线加密变量）

```bash
set -e
mkdir -p /opt/drawio
tar -xzf $ARTIFACT/drawio-release.tar.gz -C /opt/drawio

# 表结构初始化/升级（幂等：CREATE TABLE IF NOT EXISTS / INSERT IGNORE）
cd /opt/drawio/server
DB_HOST=127.0.0.1 DB_USER=drawio DB_PASSWORD="$DB_PASSWORD" npm run init-db

# 重启后端
systemctl restart drawio-server

# 健康检查
curl -fsS http://127.0.0.1:8080/api/health
```

说明：

- **目标服务器只需要 Node.js 22（运行 `server/`）+ MySQL + Nginx**，不需要 JDK/Ant。
- 首次部署前需要先手工完成：MySQL 建库/账号、`/etc/drawio/server.env`、`drawio-server.service`、Nginx 配置 —— 见 `deploy.md`。
- 部署脚本里的 `$ARTIFACT` 换成云效主机部署组件传入的制品路径（不同组件变量名不同，按控制台提示填写）。
- 若目标机 Node 版本与构建镜像不同，可把 `server/node_modules` 去掉后在目标机重新 `npm ci --omit=dev`（构建镜像用的是 Node 22，一般与生产一致即可直接用）。
- 若不用云效「主机部署」：可在构建步骤用 SSH/SCP 脚本把 `drawio-release.tar.gz` 传过去执行同样命令；或 Codeup Webhook 触发服务器脚本 `git pull && bash scripts/ci-build.sh`（那种方式服务器上要装 JDK/Ant）。
- 之前 `dev_cf` 分支的 `.github/workflows/deploy-cloudflare.yml` 是 GitHub Actions，云效不识别；本分支的 CI 以 `scripts/ci-build.sh` + 云效流水线为准。

---

## 十、服务端源码构建（每次发布在服务器上从源码全量重建）

适用于「**不信任本地/CI 是否已构建、也不依赖仓库里提交的 `app.min.js`，每次发布都让服务器自己按源码重建**」的场景。

### 10.1 服务器前置（一次性）

服务器需要：Node.js 20/22、**JDK 8+**、**Apache Ant 1.10+**、git、MySQL、Nginx。

```bash
sudo apt update
sudo apt install -y openjdk-8-jdk-headless ant git
java -version && ant -version        # 确认可用；Ant 未在 PATH 时 export ANT_HOME=/opt/apache-ant-1.10.18
```

代码放在服务器仓库目录（如 `/opt/drawio`，`git clone -b dev_guoqiang261229 <fork>`），其余 MySQL、`/etc/drawio/server.env`、`drawio-server.service`、Nginx 按 `deploy.md` 配好。

### 10.2 每次发布（一条命令）

```bash
cd /opt/drawio
sudo GIT_PULL=1 bash scripts/server-build.sh
```

`GIT_PULL=1` 会先 `git pull --ff-only` 拉取最新源码，然后 `scripts/server-build.sh` 依次执行：

1. 检查 `node` / `npm` / `java` / `ant` 并打印版本
2. **`rm -f` 删除仓库里已提交的 `app.min.js`、`viewer*.min.js`、`extensions.min.js`、`orgchart.min.js`、`shapes-14-6-5.min.js`**（避免误用旧产物）
3. 设 `ANT_OPTS=-Dfile.encoding=UTF-8`，在 `etc/build` 执行 `ant app`，**从 `js/diagramly` 等源码全量重建**全部前端包，并逐一校验产物非空
4. `cd server && npm ci --omit=dev` 按 lock 文件安装生产依赖，`node --check` 检查全部后端 JS
5. 读取 `/etc/drawio/server.env`（`DB_HOST/DB_USER/DB_PASSWORD/DB_NAME` 等），执行 `npm run init-db`（幂等建表/升级）
6. `systemctl restart drawio-server`，并轮询 `http://127.0.0.1:8080/api/health` 直到返回 `{"ok":true,"db":"up"}`
7. 打印本次构建时间和 git 提交号

可选参数（环境变量）：`ENV_FILE=/etc/drawio/server.env`、`SERVICE_NAME=drawio-server`、`SKIP_INIT_DB=1`、`SKIP_RESTART=1`（只构建不重启，用于验证）。

脚本已实测：删除预置 bundle 后 Ant 仅用源码重建成功，产物与原来一致，后端依赖/健康检查通过。

### 10.3 云效 Codeup 流水线里怎么用

- 流水线源：Codeup 仓库 + 分支
- 「主机部署」步骤（目标 ECS 加入云效主机组）：脚本只写：
  ```bash
  cd /opt/drawio && GIT_PULL=1 bash scripts/server-build.sh env ENV_FILE=/etc/drawio/server.env
  ```
  （或 `sudo GIT_PULL=1 bash scripts/server-build.sh`；`sudo` 保留环境变量用 `sudo -E`）。
- 服务器上装 JDK/Ant 一次即可；之后每次流水线触发都在服务器上从源码重建最新前端 + 安装后端依赖 + 重启。

### 10.4 Docker 方式（只用 Docker，服务器无需 Node/JDK/Ant）

提供 `docker/Dockerfile` 多阶段构建：`build` 阶段（Node 22 + JDK 8 + Ant）在镜像构建时删除旧 bundle 并 `ant app` 从源码重建前端、`npm ci --omit=dev`；`runtime` 阶段只含重建后的 webapp + server，启动时执行 `node src/init-db.js`（幂等）再启动服务。

```bash
cd /opt/drawio
docker build -f docker/Dockerfile -t drawio:latest .
docker rm -f drawio || true
docker run -d --name drawio --restart unless-stopped --network host \
  --env-file /etc/drawio/server.env -e WEBAPP_DIR=/app/webapp drawio:latest
```

- 每次 `docker build` 都从当前源码全量重建，不依赖仓库里的 `*.min.js`；服务器只需 Docker。
- 容器内 Express 已托管静态文件，可直接暴露 8080；前面仍可放 Nginx。
- 说明：本机没有 Docker 环境，Dockerfile 未做实际构建验证，逻辑与已实测的 `scripts/server-build.sh` 一致。
