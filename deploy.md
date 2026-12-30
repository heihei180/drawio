# 部署与开发指南（MySQL + Nginx 版）

本分支（`dev_guoqiang261229`）是 **Node.js 后端 + MySQL + Nginx 静态托管** 的方案。仓库内已包含全部代码：

| 路径 | 说明 |
|---|---|
| `src/main/webapp/` | draw.io 静态前端（`app.min.js` 已预打包提交，含 `CloudClient/CloudFile`） |
| `src/main/webapp/home.html` + `js/home/home.js`、`home.css` | 文件列表首页（登录拦截、文件夹、拖拽、预览图、URL 持久化、修改密码、用户管理） |
| `src/main/webapp/login.html` + `js/home/login.js` | 登录页 |
| `server/` | Node/Express 后端（MySQL、鉴权、用户管理、文件夹、文件 CRUD、缩略图） |
| `etc/build/build.xml` | 前端打包脚本（只在改了 `js/diagramly/*` 源码时才需要） |

```
浏览器
  └── https://<域名>  →  Nginx
        ├── /、/home.html、/login.html、/index.html、/js/*  →  静态文件 src/main/webapp
        └── /api/*                                          →  反向代理 → drawio-server (Node, 127.0.0.1:8080) → MySQL 8
```

## 默认账号

| 用户名 | 密码 |
|---|---|
| `admin` | `admin123456` |

由 `server/src/schema.js` 初始化写入（PBKDF2-SHA256 哈希存储）。**部署后立即在首页右上角「修改密码」修改**。

---

## 一、本地开发调试

前置：Node.js 18+（推荐 22），MySQL 8 已启动。

```powershell
cd D:\code\github\drawio\server
npm ci                       # 首次
npm run init-db              # 建库建表 + 默认 admin（可重复执行，幂等）
npm start                    # 或 npm run dev（自动重启），默认 http://localhost:8080
```

> 连接配置在 `server/src/config.js`，默认 `127.0.0.1:3306` / `root` / `root@123456` / 库名 `drawio`，可用环境变量 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`、`PORT`、`WEBAPP_DIR` 覆盖。
> 后端同时托管了前端静态文件，本地直接访问 `http://localhost:8080/`（会自动跳到登录页），不需要另外起静态服务器或 Nginx。

- 改 `js/home/*`、`home.html`、`login.html` 刷新即可；改 `server/` 后重启（`npm run dev` 会自动重启）。
- 改 `js/diagramly/*`（如 `CloudClient.js`、`CloudFile.js`、`App.js`）需要重新打包 `app.min.js`，或者编辑器 URL 临时加 `&dev=1`（见「前端打包」）。
- 登录后：右上角「修改密码」「用户管理」（管理员可见：新增用户 / 禁用启用 / 重置密码 / 角色）；首页支持新建文件夹（可无限嵌套）、新建图表、拖拽文件或文件夹到文件夹卡片或面包屑上移动、删除文件夹时内容上移到父级、浏览器刷新停留在当前文件夹（地址栏 `?folder=<id>`）。

---

## 二、首次部署（Linux 服务器）

示例以 Ubuntu 22.04 为准，其他发行版替换包管理器即可。假设部署目录 `/opt/drawio`。

### 1. 安装运行环境与代码

```bash
sudo apt update
sudo apt install -y nginx mysql-server git curl
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

sudo mkdir -p /opt/drawio && cd /opt/drawio
git clone -b dev_guoqiang261229 https://github.com/heihei180/drawio.git drawio
cd /opt/drawio
```

> 前端产物（`app.min.js` 等）已随分支提交，服务器上**不需要** JDK/Ant。

### 2. 准备 MySQL 数据库与账号

```bash
sudo mysql
```

```sql
CREATE DATABASE IF NOT EXISTS drawio CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'drawio'@'127.0.0.1' IDENTIFIED BY '换成强密码';
-- 运行期只需要增删改查；CREATE/ALTER/INDEX 用于初始化/升级表结构（init-db 幂等）
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX ON drawio.* TO 'drawio'@'127.0.0.1';
FLUSH PRIVILEGES;
```

### 3. 初始化表结构 + 默认管理员

```bash
cd /opt/drawio/server
npm ci --omit=dev
DB_HOST=127.0.0.1 DB_USER=drawio DB_PASSWORD='换成强密码' npm run init-db
```

`init-db` 会创建 `diagram`、`folder`、`users`、`sessions` 表并写入默认管理员 `admin / admin123456`。脚本全部是 `CREATE TABLE IF NOT EXISTS` / `INSERT IGNORE`，可重复执行。

### 4. 配置环境变量并以 systemd 常驻

```bash
sudo mkdir -p /etc/drawio
sudo tee /etc/drawio/server.env > /dev/null <<'EOF'
PORT=8080
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=drawio
DB_PASSWORD=换成强密码
DB_NAME=drawio
WEBAPP_DIR=/opt/drawio/src/main/webapp
EOF
sudo chmod 600 /etc/drawio/server.env

sudo tee /etc/systemd/system/drawio-server.service > /dev/null <<'EOF'
[Unit]
Description=draw.io MySQL backend
After=network.target mysql.service

[Service]
Type=simple
WorkingDirectory=/opt/drawio/server
EnvironmentFile=/etc/drawio/server.env
ExecStart=/usr/bin/node src/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now drawio-server
sudo systemctl status drawio-server --no-pager
curl http://127.0.0.1:8080/api/health      # 期望 {"ok":true,"db":"up"}
```

> 若 `node` 不在 `/usr/bin/node`，用 `which node` 确认后修改 `ExecStart`。
> Windows 服务器可改用 [NSSM](https://nssm.cc/) 注册服务：`nssm install drawio-server "C:\Program Files\nodejs\node.exe" "D:\code\github\drawio\server\src\index.js"`，并在 `AppEnvironmentExtra` 里配置同名环境变量。

### 5. Nginx 配置

创建 `/etc/nginx/sites-available/drawio.conf`（内容如下），其中 `draw.example.com` 换成你的域名：

```nginx
server {
    listen 80;
    server_name draw.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name draw.example.com;
    ssl_certificate     /etc/letsencrypt/live/draw.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/draw.example.com/privkey.pem;

    # 单文件 XML 上限 50MB，留出余量
    client_max_body_size 60m;

    # 静态前端：直接指向仓库 webapp 目录
    root /opt/drawio/src/main/webapp;
    index index.html;

    location = / { return 302 /home.html; }

    location / {
        try_files $uri $uri/ =404;
        add_header Cache-Control "no-cache";
        gzip on;
        gzip_types application/javascript text/css text/xml application/xml application/json image/svg+xml;
    }

    # API 反代到 Node 后端
    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;   # HTTPS 下给登录 Cookie 加 Secure
        proxy_read_timeout 120s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/drawio.conf /etc/nginx/sites-enabled/drawio.conf
sudo nginx -t

# 还没有证书时先申请（certbot 会自动改成 443 并补全证书路径），
# 或先只保留 80 端口的简洁 server 块，用 certbot 申请后替换为上面的完整配置
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d draw.example.com

sudo systemctl reload nginx
```

> 只部署在域名根路径即可（`home.js` 里 API 是相对路径 `/api/files`）。如需部署到子路径，要同步修改 `home.js` 里的 `API` 常量和前端其它 `/api/...` 引用。
> 不想用域名时，去掉 443 server 块、改用 `listen 80;`，用 `http://服务器IP/` 访问也能运行（建议正式使用还是配 HTTPS）。

### 6. 验证

1. 打开 `https://draw.example.com/` → 跳转 `/login.html`
2. 用 `admin / admin123456` 登录 → 进入 `/home.html`
3. 右上角「修改密码」改掉默认密码
4. 管理员点「用户管理」：新增用户、禁用/启用、重置密码
5. 新建文件夹 → 进入 → 再建子文件夹 → 在里面新建图表 → 编辑器画图自动保存（Network 可见 `PUT /api/files/<id>`）→ 浏览器后退回列表，卡片出现 SVG/PNG 预览图
6. 在子文件夹内刷新页面 → 仍停留在该文件夹（地址栏 `?folder=<id>`）
7. 拖动文件卡片到文件夹卡片 / 面包屑 → 移动成功
8. `https://draw.example.com/api/health` 返回 `{"ok":true,"db":"up"}`

查看日志排查：`sudo journalctl -u drawio-server -f`、`/var/log/nginx/error.log`。

---

## 三、账号管理

### 界面操作（推荐）

- **修改自己的密码**：首页右上角「修改密码」→ 原密码 + 新密码（至少 6 位）→ 保存；其他会话失效，当前会话保留。
- **用户管理（仅管理员）**：首页右上角「用户管理」
  - 新增用户：用户名（2-32 位、不含空白）+ 初始密码（≥6 位）+ 角色（普通用户 / 管理员）
  - 禁用/启用：禁用后该用户已登录会话立即失效，登录提示「账号已被禁用」
  - 重置密码：重置后该用户所有会话失效
  - 限制：不能禁用自己的账号、不能改自己的角色；至少保留一个可用管理员
- 每个用户只能看到 / 修改自己创建的图表和文件夹（按 `owner_id` 隔离）。

### 忘记管理员密码（命令行兜底）

```bash
cd /opt/drawio/server
node scripts/hash-password.js "你的新密码"
# 输出：pbkdf2_sha256$100000$<盐>$<哈希>

mysql -u root -p drawio
```

```sql
UPDATE users SET password_hash = '把上面输出的整行粘贴到这里', disabled = 0 WHERE username = 'admin';
```

### 老数据归属

升级前已存在、`owner_id` 为空的历史图表登录后看不到，可归属给 admin：

```sql
UPDATE diagram SET owner_id = 'c9fe3b23-1abe-4cda-966d-7e140be92626' WHERE owner_id IS NULL;
```

---

## 四、日常更新与发布

### 推荐：服务端一键源码构建 + 发布（每次全量重建，不依赖仓库里的 `app.min.js`）

服务器需一次性装好构建工具：`sudo apt install -y openjdk-8-jdk-headless ant`（已有 Node 22 的前提下）。之后每次发布：

```bash
cd /opt/drawio
sudo GIT_PULL=1 bash scripts/server-build.sh
```

脚本会：`git pull --ff-only` → **删除已提交的 `*.min.js` 并用 Ant 从源码全量重建前端** → `server && npm ci --omit=dev` → 读取 `/etc/drawio/server.env` 执行 `init-db`（幂等）→ `systemctl restart drawio-server` → 轮询 `/api/health` 校验。云效流水线的「主机部署」步骤里也只需执行这一条命令。详见 `build.md` 第十节。

### 手动分步（等价操作）

```bash
cd /opt/drawio
sudo git pull
# 改了 js/diagramly/*（或想确保最新）时，在服务器上重建前端
(cd etc/build && sudo -E env ANT_OPTS='-Dfile.encoding=UTF-8' ant app)
# 后端依赖有变化时
(cd server && sudo npm ci --omit=dev)
# 表结构有变化时（init-db 幂等，可每次执行）
(cd server && DB_USER=drawio DB_PASSWORD='强密码' npm run init-db)
sudo systemctl restart drawio-server
```

- 只改前端 `js/home/*`、`home.html`、`login.html`：`git pull` 后刷新浏览器即可（Nginx 直接读文件，无需 reload）。
- 改了 `js/diagramly/*` 源码（`CloudClient.js`、`CloudFile.js`、`App.js` 等）：用上面的 `scripts/server-build.sh` 在服务器重建，或本地重新打包并提交 `app.min.js`（见下）。
- 改了 `server/` 后端：`git pull` + `systemctl restart drawio-server`。

### 前端打包（改 `js/diagramly` 源码后执行）

```powershell
$env:ANT_OPTS = '-Dfile.encoding=UTF-8'
& 'D:\soft\apache\apache-ant-1.10.18\bin\ant.bat' -f D:\code\github\drawio\etc\build\build.xml app
```

产物：`src/main/webapp/js/app.min.js`（以及 `extensions.min.js`、`orgchart.min.js`、`viewer*.min.js`）。需要 JDK 8 + Ant。

---

## 五、备份与安全

```bash
# 每天凌晨 3 点备份（保留 14 天）
sudo crontab -e
0 3 * * * mysqldump --single-transaction drawio | gzip > /backup/drawio_$(date +\%F).sql.gz && find /backup -name 'drawio_*.sql.gz' -mtime +14 -delete
# 恢复
gunzip < /backup/drawio_2026-12-30.sql.gz | mysql drawio
```

- 防火墙只开放 80/443：`sudo ufw allow 'Nginx Full' && sudo ufw enable`；MySQL 只监听 `127.0.0.1`。
- `/etc/drawio/server.env` 权限 `600`；生产环境不要沿用开发密码 `root@123456`。
- 必须使用 HTTPS（登录 Cookie 在 HTTPS 下自动带 `Secure`；`X-Forwarded-Proto $scheme` 必须保留）。
- Nginx `client_max_body_size 60m` 与后端 50MB 文件上限保持一致。
- 备份文件不要放在 web 可访问目录。

---

## 六、API 一览（同源 JSON，除登录外均需登录 Cookie `drawio_session`）

| 方法 & 路径 | 说明 |
|---|---|
| `GET /api/health` | `{ok:true, db:'up'}`（无需登录） |
| `POST /api/auth/login` | 登录 `{username, password}` → 设置 Cookie |
| `POST /api/auth/logout` | 退出 |
| `GET /api/auth/me` | 当前用户 |
| `POST /api/auth/change-password` | 修改自己的密码 `{oldPassword, newPassword}` |
| `GET/POST /api/users`、`PATCH /api/users/:id` | 用户管理（管理员） |
| `GET /api/folders?parentId=root\|<id>` | 文件夹列表（含 `itemCount`） |
| `GET /api/folders/:id` | 文件夹信息 + 面包屑路径 `path` |
| `POST /api/folders`、`PATCH /api/folders/:id`、`DELETE /api/folders/:id` | 新建 / 重命名移动 / 删除（内容上移到父级） |
| `GET /api/files?folderId=root\|<id>&q=&trash=1` | 文件列表（不传 `folderId` = 全部，供最近/搜索使用） |
| `POST /api/files` | 新建 `{name?, xml?, folderId?}` |
| `GET /api/files/:id` | 文件详情（含 `hasThumbnail`） |
| `PUT /api/files/:id` | 保存 `{xml, version, name?, overwrite?}`；版本不符 409 |
| `PATCH /api/files/:id` | 重命名 / 移动 `{name?, folderId?}` |
| `DELETE /api/files/:id` | 软删回收站（`?hard=1` 彻底删除） |
| `POST /api/files/:id/restore` | 从回收站恢复 |
| `PUT/GET /api/files/:id/thumbnail` | 上传/读取预览图（PNG） |

---

## 七、故障排查

| 现象 | 原因与处理 |
|---|---|
| 打开首页 502 | Node 后端没起来：`sudo systemctl status drawio-server`、`journalctl -u drawio-server -n 100` |
| 首页/接口 404 且 `/api/health` 不通 | 检查 Nginx 的 `location /api/` 是否指到 `127.0.0.1:8080`；后端端口是否被占用 |
| 登录后刷新又跳回登录页 | 必须 HTTPS 或 `X-Forwarded-Proto` 丢失导致 Cookie 问题；检查 Nginx 配置及时间是否正常 |
| 保存大图报 413 | Nginx `client_max_body_size` 调大（与后端 50MB 限制匹配） |
| 报 `ER_ACCESS_DENIED_ERROR` | `server.env` 里 `DB_USER/DB_PASSWORD` 不对；确认用户 host 为 `'drawio'@'127.0.0.1'` |
| 报 `Table 'drawio.xxx' doesn't exist` / `Unknown column` | 没跑或没跑完 `npm run init-db`；用部署账号重新执行一次 |
| 列表没有预览图 | 旧文件打开一次会自动补生成；新建文件保存后生成；检查 `/api/files/:id/thumbnail` 是否 200 |
| 刷新后回到根目录 | 地址栏应带 `?folder=<id>`；确认用最新代码（`git pull`）并硬刷新 |
| 页面还是旧版本 | 改了 `js/diagramly/*` 忘记 `ant app` 重新打包提交，或浏览器缓存（Ctrl+F5） |

---

## 八、与 Cloudflare 版（`dev_cf` 分支）的关系

- `dev_cf` 分支是同一套前端功能 + **Cloudflare Workers + D1** 后端，部署方式见该分支下的 `deploy.md`（`wrangler deploy`，无需服务器）。
- 本分支 `dev_guoqiang261229` 为 **MySQL + Nginx** 版；两边各自独立维护，`server/` 与 `cloudflare/src/worker.js` 的接口语义保持一致（都支持登录、用户管理、文件夹、缩略图）。
- 本地开发时旧的独立目录 `d:/code/github/drawio-server` 与仓库内 `server/` 是同一份后端，仓库内 `server/` 为准。
