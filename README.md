# 晚自习请假收集系统

一个基于 **腾讯云开发 CloudBase** 的晚自习请假收集与每日定时推送系统。学生填写请假、班长后台管理、每日定时把请假名单生成图片并推送到群机器人。前端为单文件静态页面，后端为 PostgreSQL 数据库 + 云函数，无需自建服务器。

> 本项目使用虚拟示例数据，可直接开源使用。所有环境专用凭据均已从源码中抽离，提交仓库前请按本文档配置。

---

## 功能特性

- **学生填写页**：选姓名（班级名单点选）、选请假时段、填原因，一人一天一条，重复提交自动覆盖；提交日期始终为当天，随日期自动更新，不切换为次日。
- **提交时间窗**：每天在「开始时刻」（默认 `06:00`）至「截止时刻」（默认 `17:30`）之间可提交；截止后停止，次日开始时刻自动重新开放。两个时刻均由班长在后台「设置」页修改（HH:MM）。
- **班长后台**：口令登录、按日期查看/编辑/删除请假记录、**手动代填请假**（选姓名/时段/原因补录，同日同人覆盖）、**长期请假管理**、查看报告、在线修改班级名/时段/开始时刻/截止时刻/名单。
- **长期请假**：班长可为同学设置一段连续日期的长期请假（姓名唯一，提前结束=改结束日期保留历史）。期间本人**禁止提交**（服务端拦截，可撤销当天记录）；其会显示在请假名单并标注「长期」，且**不计入未请假名单**；每日推送同步生效。
- **近一月请假交叉表**：导出 CSV（Excel 可打开），第一列学号、第二列姓名、后每列一天（近 30 天），单元格为「请假 / 长期」，未请假当天留空。
- **请假名单图片导出**：服务端用 canvas 渲染灰极简风格名单 PNG，中文正常、无署名。
- **未请假名单（出勤名单）**：自动用全班名单减去当日请假人、长期请假人生成「未请假名单」，支持在后台导出 PNG、在报告页切换查看；每日定时推送时一并推送到钉钉（第二条消息）。
- **每日定时推送**：默认每天 17:32 生成当天【请假名单】+【未请假名单】两张图并推送到群机器人（默认钉钉，可选企业微信 / QQ）。
- **多渠道可选**：钉钉（加签）、企业微信、QQ 群机器人，各自独立开关，单渠道失败不影响其他。
- **名单管理工具**：命令行一键列出/添加/批量导入/删除班级名单，绕过前端与口令。

---

## 目录结构

```
.
├── index.html                  # 前端单文件（填写/后台/报告/设置）
├── config.js                   # 【本地私密】前端环境配置（gitignore，不提交）
├── config.example.js           # 前端配置模板 → 复制为 config.js
├── cloudbaserc.json            # 【本地私密】云函数部署配置（gitignore，不提交）
├── cloudbaserc.example.json    # 部署配置模板 → 复制为 cloudbaserc.json
├── db/
│   ├── schema.sql              # 建表 + 视图 + RLS 策略 + 初始配置
│   ├── seed.sql                # 虚拟示例名单（30 人）
│   ├── migration_001_device_pin.sql   # 升级：设备标识 + 请假码表
│   ├── migration_002_student_pin.sql  # 升级：学号 + 明文码 + roster 视图隔离
│   └── migration_003_leaves_privacy.sql # 升级：收回 leaves 匿名读（前台隐私隔离）
├── functions/
│   ├── hello/                  # HTTP 示例函数（连通性验证）
│   ├── submit/                 # 学生提交/撤销请假
│   ├── admin/                  # 班长后台（口令校验、增删改、配置）
│   ├── dailyPush/              # 定时出图 + 多渠道推送（含 font.ttf 中文字体）
│   └── qqCallback/             # QQ Webhook 回调（捕获 group_openid，可选）
├── tools/
│   ├── roster.js               # 名单管理命令行工具
│   ├── config.json             # 【本地私密】工具凭据（gitignore，不提交）
│   └── config.example.json     # 工具配置模板
├── .gitignore                  # 排除所有私密文件与依赖
└── README.md
```

**可以安全提交到 GitHub 的文件**：`index.html`、`config.example.js`、`cloudbaserc.example.json`、`db/*`、`functions/*/index.js`、`functions/*/package.json`、`functions/dailyPush/font.ttf`、`functions/*/scf_bootstrap`、`tools/roster.js`、`tools/config.example.json`、`.gitignore`、`README.md`。

**绝对不要提交**：`config.js`、`cloudbaserc.json`、`tools/config.json`（已写入 `.gitignore`）。

---

## 从零部署

### 前置条件

1. 一个腾讯云账号，开通 **云开发 CloudBase**（国内站），创建一个环境（记录 **环境 ID**）。
2. 环境内开通 **PostgreSQL 数据库**（体验环境/按量环境均可）。
3. 本地安装 **Node.js 18+** 与 **CloudBase CLI**：
   ```bash
   npm install -g @cloudbase/cli
   tcb login
   ```
4. 在控制台创建两个 **API Key**：
   - **发布公钥 Publishable Key**（匿名只读）：给前端 `config.js` 的 `publishableKey` 用。
   - **服务端 API Key**（服务角色）：给云函数 `CLOUDBASE_APIKEY` 和名单工具用。

### 步骤 1：初始化数据库

在 CloudBase 控制台的数据库面板（或 `tcb db execute`）依次执行：

```bash
tcb db execute --sql "$(cat db/schema.sql)"
tcb db execute --sql "$(cat db/seed.sql)"
```

`schema.sql` 会创建 `roster` / `leaves` / `app_config` 三张表、`config_public` 视图和匿名读策略，并写入示例配置（`class_name=示例班级`、默认口令 `admin888`）。`seed.sql` 写入 30 名虚拟同学。

> 默认口令哈希：`pass_salt=demo-salt-2026`，`admin_pass_hash=sha256(pass_salt + 'admin888')`。上线后请在后台「设置」页修改口令。

### 步骤 2：配置本地凭据文件

```bash
cp config.example.js config.js
cp cloudbaserc.example.json cloudbaserc.json
cp tools/config.example.json tools/config.json
```

分别填入：

- `config.js`：`envId`、`region`、`publishableKey`（发布公钥）。
- `cloudbaserc.json`：把 `YOUR_ENV_ID` 全部替换为你的环境 ID；`dailyPush` 的 `CLOUDBASE_APIKEY` 填服务端 API Key。
- `tools/config.json`：`envId`、`region`、`serverApiKey`（服务端 API Key）。

> 这三个文件已加入 `.gitignore`，仅存在于本地，不会进入仓库。

### 步骤 3：部署云函数

```bash
tcb fn deploy hello --force
tcb fn deploy submit --force
tcb fn deploy admin --force
tcb fn deploy dailyPush --force
tcb fn deploy qqCallback --force
```

> `dailyPush` 依赖 `@cloudbase/js-sdk` 和 `@napi-rs/canvas`。仓库未提交 `node_modules`，部署前需在 `functions/dailyPush/` 下执行 `npm install`（用国内镜像更快：`npm install --registry=https://registry.npmmirror.com`），并确认 `font.ttf` 与 `index.js` 同目录。提交到 GitHub 时可忽略 `node_modules`（`.gitignore` 已配置），但部署机上需能安装依赖。

### 步骤 4：部署前端

```bash
tcb hosting deploy index.html -e <你的环境ID>
tcb hosting deploy config.js   -e <你的环境ID>
```

两个文件都要上传（`index.html` 通过 `<script src="./config.js">` 读取环境配置）。

### 步骤 5：设置每日定时推送

```bash
tcb fn trigger create dailyPush --trigger-name daily1735 --cron "0 35 17 * * * *"
```

cron 为 7 位（秒 分 时 日 月 周 年）。上例为每天 17:35（服务器按北京时间计算应报日期）。

### 步骤 6：配置群机器人

登录班长后台 → 「设置」页，按需要开启渠道并填入凭据：

- **钉钉**（默认）：填 Webhook 地址（`...access_token=xxx`）；若设了加签，再填 `SEC` 开头的密钥。
- **企业微信**：填群机器人 Webhook。
- **QQ**（可选）：填 AppID / AppSecret；把回调地址填到 QQ 开放平台并订阅群事件，机器人入群后 `group_openid` 会自动写入。

只想用钉钉时，保持「钉钉」开、其他两个关即可（默认即如此）。

#### 推送图片的缓存机制

每天推送的请假名单图与未请假名单图会上传到 CloudBase 存储 `reports` bucket 并通过公网直链发给群机器人。**图片文件名带内容哈希**：

```
leave-2026-11-29-847b29f5.png
present-2026-11-29-9c728102.png
```

哈希取图片内容的 MD5 前 8 位。这样名单内容一变，文件名和直链就跟着变，CDN 与钉钉客户端不会把新图误缓存成旧图。若改成固定文件名（如 `leave-2026-11-29.png`），在名单更新后重新推送，就可能出现「文字统计是本次实时数据、图片却是上一次旧快照」的错位——文字说 0 人、图片却显示几人，或未请假图里混进了请假人的名字。遇到这种图文不符，先确认图片直链是否每天随内容变化。

---

## 数据库结构

后端使用 CloudBase 内的 **PostgreSQL** 数据库，全部结构定义在 `db/` 目录，无自建数据库服务。

### 文件说明

| 文件 | 作用 |
| --- | --- |
| `db/schema.sql` | 建表、公开视图、行级安全策略（RLS）、初始配置。新环境必须先执行。 |
| `db/seed.sql` | 写入虚拟示例名单（30 名「示例同学」），供演示/开源使用。 |
| `db/migration_001_device_pin.sql` | 已有环境升级用：加 `device_id` 列、建 `student_pins` 表。幂等可重复执行。新环境执行 `schema.sql` 后无需再执行。 |
| `db/migration_002_student_pin.sql` | 已有环境升级用：`roster` 加 `student_id`、`student_pins` 加 `pin_plain`，建 `roster_public` 视图并收回 roster 匿名权限。幂等可重复执行。新环境执行 `schema.sql` 后无需再执行。 |
| `db/migration_003_leaves_privacy.sql` | 前台隐私隔离：收回匿名对 `leaves` 的 SELECT（前台只能经云函数看到本设备记录，后台经口令看全部）。幂等可重复执行。 |
| `db/migration_004_open_time.sql` | 开放时刻可配置：`app_config` 加 `open_time`（默认 06:00），公开视图 `config_public` 暴露之。幂等可重复执行。 |
| `db/migration_005_long_leaves.sql` | 新增长期请假表 `long_leaves`（姓名唯一、起止日期、原因，匿名不可读写）。幂等可重复执行。 |
| `tools/backup.js` | 线上全表备份：拉取 `roster / leaves / leaves_bak / long_leaves / app_config / student_pins` 导出 JSON + CSV 到 `backups/<时间戳>/`（`backups/` 已被 `.gitignore` 排除）。 |
| `tools/setStudentPins.js` | 一次性脚本模板：导入学号 + 按学号后四位批量初始化请假码。按自己班级修改清单后运行。 |

### 数据表

**1. `roster` — 班级名单**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | BIGSERIAL PK | 自增主键 |
| `name` | TEXT NOT NULL | 学生姓名 |
| `sort_order` | INTEGER NOT NULL | 显示顺序（姓名按钮按此排序） |
| `student_id` | TEXT | 学号（仅服务端可读；初始请假码取其后四位） |

**2. `leaves` — 请假记录**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | BIGSERIAL PK | 自增主键 |
| `leave_date` | DATE NOT NULL | 请假日期 |
| `name` | TEXT NOT NULL | 学生姓名（对应 `roster.name`） |
| `slot` | TEXT NOT NULL | 请假时段 |
| `reason` | TEXT NOT NULL | 请假原因 |
| `created_at` | TIMESTAMPTZ | 创建时间（默认 now()） |
| `updated_at` | TIMESTAMPTZ | 更新时间（默认 now()） |
| `device_id` | TEXT NOT NULL | 提交设备标识（默认空串）；一台设备一天限 1 条的依据 |

- 唯一约束 `UNIQUE (leave_date, name)`：一人一天只有一条记录，重复提交自动覆盖（`submit` 云函数先查后 update/insert）。
- 索引 `(leave_date, device_id)`：支撑设备限额查询。

**3. `student_pins` — 请假码（服务端专属，匿名不可读）**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | TEXT PK | 学生姓名（对应 `roster.name`） |
| `pin_salt` | TEXT NOT NULL | 请假码盐 |
| `pin_hash` | TEXT NOT NULL | 哈希 `sha256(pin_salt + 4位数字)` |
| `pin_plain` | TEXT | 明文码，仅供班长后台「请假码管理」查看/设置（匿名不可读） |
| `created_at` / `updated_at` | TIMESTAMPTZ | 创建 / 更新时间 |

- 开启 RLS 且**不建任何 anon 策略、显式 `REVOKE ALL FROM anon`**：匿名用户读不到请假码哈希与明文，只有云函数（服务端权限）可读写。
- 初始码可按学号后四位批量初始化（见 `tools/setStudentPins.js`）；班长后台可查看、重设、清除。

**3b. `long_leaves` — 长期请假（服务端专属，匿名不可读）**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | BIGSERIAL PK | 主键 |
| `name` | TEXT UNIQUE | 学生姓名（一人同一时刻一段记录） |
| `start_date` / `end_date` | DATE | 起止日期（`end_date >= start_date`） |
| `reason` | TEXT | 长期请假原因（去标签后至少 10 字） |
| `created_at` / `updated_at` | TIMESTAMPTZ | 创建 / 更新时间 |

- 开启 RLS 且显式 `REVOKE ALL FROM anon`，仅云函数可读写。班长后台「长期请假管理」增改查删；**提前结束 = 改 `end_date`**（保留历史区间）。
- 期间该生禁止提交（`submit` 服务端拦截，返回 `longLeave`），但可撤销当天记录；其显示在请假名单并标注「长期」，且从「未请假名单」中排除。

**4. `app_config` — 全局配置（单行，`key='main'`）**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `key` | TEXT PK | 固定为 `main` |
| `class_name` | TEXT | 班级名称 |
| `slots` | JSONB | 可选请假时段数组 |
| `open_time` | TEXT | 每日开始提交时刻（如 `06:00`，后台可改） |
| `deadline` | TEXT | 每日截止提交时刻（如 `17:30`，后台可改） |
| `pass_salt` | TEXT | 口令盐 |
| `admin_pass_hash` | TEXT | 口令哈希 `sha256(pass_salt + 明文)` |
| `channels` | JSONB | 推送渠道开关 `{wecom,dingtalk,qq}` |
| `wecom_webhook` / `dingtalk_webhook` / `dingtalk_secret` | TEXT | 企业微信 / 钉钉凭据 |
| `qq_appid` / `qq_appsecret` / `qq_group_openid` | TEXT | QQ 机器人凭据 |
| `push_token` | TEXT | 兼容旧版推送令牌字段 |

### 公开视图与安全

- **`config_public` 视图**：只暴露 `key / class_name / slots / deadline / open_time`，前端匿名只读此视图；口令哈希、Webhook、Secret 等物理密钥字段不在视图内，杜绝泄露。
- **`roster_public` 视图**：只暴露 `id / name / sort_order`。`roster` 基表含 `student_id`（学号），**不对匿名开放**——因为请假码初始值是学号后四位，学号若匿名可读等于请假码泄露。前端读名单一律走此视图。
- **行级安全（RLS）**：五张表（`roster` / `leaves` / `long_leaves` / `app_config` / `student_pins`）均开启 RLS；匿名角色（`anon`）仅被授予 `config_public`、`roster_public` 两个视图的 SELECT；`leaves`、`long_leaves`、`app_config`、`student_pins`、`roster` 基表**均不对匿名开放**；所有写操作统一走云函数（服务端权限），不对前端开放。
- **请假明细隔离（前台看不到谁请假）**：`leaves` 已收回匿名 SELECT。填写页只经 `submit` 云函数 `action=mine` 按设备标识读取**本设备自己那一条**（同设备重开可见自己请假）；班长后台经 `admin` 云函数（口令）读全部；定时推送云函数以服务端权限读全部。前台人数统计只取服务端返回的纯数字 `count`，不含任何姓名/原因。报告页（`?date=`）也需班长口令才能出图。
- **未请假名单算法**：不存表，实时计算 —— `roster` 全员姓名减去当日 `leaves` 姓名、再减去当天处于 `long_leaves` 区间者，按 `sort_order` 排序（仅后台/推送可用）。长期请假者则纳入请假名单并标注「长期」。

### 关系示意

```
roster (1) ──< leaves (N)         通过 name 关联（逻辑关联，无外键）
roster (1) ──< student_pins (1)   按姓名存请假码（服务端专属，匿名不可读）
app_config (1)                    单行全局配置，被所有云函数读取
        │
        ├──> config_public 视图 ──┐
        └──> roster_public 视图 ──┴──> 前端匿名只读（均不含敏感列）
```

---

## 内网穿透部署

本系统前端为静态页面、后端托管在 CloudBase，**正常情况无需内网穿透**：直接把 `index.html` + `config.js` 部署到 CloudBase 静态托管即可（见「步骤 4」）。只有在以下场景才需要内网穿透：

- 想把**页面跑在自己电脑/内网服务器**上（本地 Nginx、家庭主机、校园内网机器），而不是云端静态托管；
- 让外网的人能访问你本地的开发/演示页面；
- 云函数仍用 CloudBase，只有前端页面放在本地。

### 原理

内网穿透工具会把公网的一个 HTTPS 地址映射到你本机的某个端口。前端页面通过公网地址访问，页面里的云函数/数据库请求依然直连 CloudBase（SDK 走公网 API），因此**穿透只解决"页面在哪里托管"的问题**，不改变后端架构。

```
外网用户 ──HTTPS──> 穿透工具公网域名 ──隧道──> 本机 127.0.0.1:8080（前端页面）
                                                      │
                                                      └── SDK 直连 CloudBase（数据库/云函数）
```

### 方案 A：cpolar（国内可用，推荐新手）

1. 注册 [cpolar](https://www.cpolar.com/)，安装客户端（Windows 有图形界面）。
2. 本地用任意静态服务器托管前端目录，例如：
   ```bash
   npx serve . -l 8080
   # 或 Python：python -m http.server 8080
   ```
3. 启动隧道，把本机 8080 暴露出去：
   ```bash
   cpolar http 8080
   ```
4. 控制台会给出形如 `https://xxxx.cpolar.cn` 的公网地址，发给使用者即可。免费版地址随机、会变；固定域名需付费套餐。

### 方案 B：frp（自建服务器，稳定可控）

适合已有一台公网服务器的情况。在公网服务器部署 `frps`，内网机器部署 `frpc`：

```ini
# frpc.ini（内网机器）
[web]
type = tcp
local_ip = 127.0.0.1
local_port = 8080
remote_port = 8080
```

用户通过 `http://你的公网服务器IP:8080` 访问。可再配合 Nginx + 证书提供 HTTPS。

### 方案 C：ngrok / Cloudflare Tunnel

- **ngrok**：`ngrok http 8080`，免费版同样随机域名。
- **Cloudflare Tunnel**（`cloudflared tunnel --url http://localhost:8080`）：免费、较稳定，适合临时演示。

### 穿透部署注意事项

1. **凭据文件要一起放在被托管的目录**：`config.js` 必须与 `index.html` 同目录，且 `publishableKey` 已正确填入，否则页面初始化失败。
2. **HTTPS 优先**：现代浏览器对混合内容（HTTPS 页面请求 HTTP 资源）有限制，穿透地址尽量用 HTTPS。
3. **云函数不受影响**：提交、后台、定时推送仍走 CloudBase，与页面是否穿透无关；钉钉/QQ 机器人配置保持不变。
4. **安全**：内网穿透把本机服务暴露到公网，务必不要托管含服务端 API Key 的文件（`cloudbaserc.json`、`tools/config.json`）；演示结束及时关闭隧道。
5. **固定访问地址**：若需长期稳定访问，建议直接用 CloudBase 静态托管（分配固定域名），穿透更适合临时演示与内网开发调试。

---

## 防代填与请假码

系统在没有登录用户的前提下，用「设备标识 + 自助请假码」两道机制防止一台设备批量代填、以及同学之间冒名请假。

### 设备标识（自动，学生无感）

- 学生首次打开页面时，前端自动生成一串随机标识（`crypto.randomUUID`）存入浏览器 `localStorage`（键 `ylxq_did`），之后每次提交随请求带上；全程无需输入、班长无需发放任何东西。
- **一台设备每天（应报日）只能为一人提交请假**。同一人修改自己的记录不算新提交，撤销后重新提交也放行；替第二个人提交会被拒绝，提示联系班长。
- 标识是随机串、不含个人信息。学生主动清除浏览器数据会换一个新标识（等同新设备）；极个别禁用本地存储的浏览器会自动降级（放行提交、设备号留空），班长后台能看到。

### 自助请假码（防冒名）

- **首次提交时自己设一个 4 位数字码**，随提交保存到服务端（只存 `sha256(盐 + 码)` 哈希，见 `student_pins` 表）。之后每次**提交或撤销**都要输入这个码。
- 也可以由班长**批量初始化**：把学号写入名单（`roster.student_id`），运行 `tools/setStudentPins.js` 即可为每人设置「学号后四位」为初始码。
- 码只与姓名绑定，与设备无关——换手机、换浏览器只要码对就能提交/修改。
- 忘记码：班长后台「请假码管理」可查看当前码、重设新码或清除（清除后其下次提交时重新设置）。
- 服务端对同一姓名连续输错 5 次做了 10 分钟限速，防在线穷举。
- ⚠️ 安全提示：若用「学号后四位」作初始码，学号必须保持服务端专属（本项目的 `roster` 基表已对匿名收回权限，前端只读 `roster_public` 视图，拿不到学号）。若你自行改造，切勿把学号暴露到匿名可读的接口。

### 班长后台排查

- 每条请假记录显示**设备标识前 8 位**；同一设备当天替多人提交会标注「同设备多条」。
- 对已设码的同学，操作列有「重置码」按钮（可解锁被冒设/忘记码的情况）。
- CSV 导出含「设备标识」列，便于离线核对。

### 升级已有环境

老环境（无这两张结构）执行幂等迁移即可，执行前会自动备份 `leaves`：

```bash
tcb db execute -e <envId> -f db/migration_001_device_pin.sql
```

迁移后重新部署 `submit` / `admin` 云函数与前端 `index.html` 即生效。老请假记录的 `device_id` 为空串、老同学无请假码记录，均向后兼容（下次提交时自然引导设码）。

### 局限性（诚实说明）

- 设备标识是**软约束**：清浏览器数据、换设备、用隐私模式都能绕过，它主要拦"一台手机给全班代填"，拦不住刻意规避。
- 请假码防的是"不知道你码的同学随手替你请假"；码若被告知或泄露，他人仍可冒用——这是无实名体系的固有限制。
- 首次设码存在"被他人抢先注册"的理论可能（无实名无法完全避免），靠班长后台「重置码」兜底。建议通知同学尽早提交完成设码。
- 真正要 100% 防冒名只能引入登录（微信/手机验证码），本方案是在"零登录、零发放、零输入成本"前提下的合理折中。

---

## 名单管理工具

`tools/roster.js` 通过服务端 API Key 直接读写数据库，无需前端/口令：

```bash
node tools/roster.js list                   # 列出班级名单
node tools/roster.js add 张三 李四           # 追加姓名
node tools/roster.js import names.txt       # 批量导入（每行一个姓名，跳过重复）
node tools/roster.js replace names.txt      # 用文件整体替换名单
node tools/roster.js remove 张三            # 删除姓名
node tools/roster.js reset                  # 清空名单（危险）
node tools/roster.js leaves                 # 查看全部请假记录
node tools/roster.js leaves 2026-11-29      # 查看指定日期
node tools/roster.js clear-leaves           # 清空请假记录（危险）
node tools/roster.js class "示例班级"       # 修改班级名称
```

> 工具依赖 `@cloudbase/js-sdk`，会优先复用 `functions/dailyPush/node_modules`；若无，请在 `tools/` 下执行 `npm install @cloudbase/js-sdk@3.11.2`。

---

## 口令机制

- 存储：`admin_pass_hash = sha256(pass_salt + 明文口令)`，`pass_salt` 为随机串。
- 默认：口令 `admin888`，salt `demo-salt-2026`。
- 修改：后台「设置」页填新口令即可（自动换 salt 重算哈希）；或执行：
  ```bash
  node -e "const c=require('crypto'),s=c.randomBytes(4).toString('hex');console.log(s,c.createHash('sha256').update(s+'新口令').digest('hex'))"
  ```
  再用 SQL 更新 `app_config.pass_salt` 与 `admin_pass_hash`。

---

## 数据模型

| 表 | 说明 |
|---|---|
| `roster(id, name, sort_order)` | 班级名单 |
| `leaves(id, leave_date, name, slot, reason, created_at, updated_at)` | 请假记录，`UNIQUE(leave_date,name)` |
| `long_leaves(id, name, start_date, end_date, reason, created_at, updated_at)` | 长期请假，`name` 唯一，匿名不可读写 |
| `app_config(key, class_name, slots, open_time, deadline, pass_salt, admin_pass_hash, push_token, channels, wecom_webhook, dingtalk_webhook, dingtalk_secret, qq_appid, qq_appsecret, qq_group_openid)` | 全局配置（密钥字段只存服务端） |

`config_public` 视图只暴露 `key / class_name / slots / deadline / open_time`，前端匿名读取，密钥字段不会泄露。

---

## 安全注意事项

1. **私密文件不提交**：`config.js`、`cloudbaserc.json`、`tools/config.json` 含环境凭据，务必保持 gitignore。
2. **群机器人 Webhook / 加签密钥**等同于"往群里发消息的钥匙"，不要发到公开渠道或截图外传。泄露后删除机器人重建并更新配置。
3. **服务端 API Key** 拥有管理员权限，只在云函数环境变量与本地工具配置中使用，绝不下发到前端。
4. **默认口令 `admin888`** 仅供演示，正式使用请在后台修改。
5. 发布公钥（Publishable Key）设计为可公开，但仍建议只给必要的匿名读权限。

---

## 常见问题

- **页面显示"初始化失败"/姓名列表为空**：检查 `config.js` 的 `envId`/`publishableKey` 是否正确；确认前端资源中 `config.js` 与 `index.html` 同目录部署；在云开发控制台确认已开启匿名登录，且 `config_public`/`roster_public` 视图的匿名读权限已创建（`leaves` 基表从 v3 起**不对匿名开放**，前台改为经 `submit` 云函数 `action=mine` 读取）。
- **定时不推送**：用 `tcb fn detail dailyPush` 查看 Triggers 是否正确；确认后台设置里对应渠道已开启且凭据已填。
- **钉钉推送报加签错误**：确认 Webhook 与 `SEC` 密钥配对正确，服务器时间与北京时间一致。
- **名单图片中文方框**：确认 `functions/dailyPush/font.ttf` 存在且为可渲染中文的字体文件。
- **推送文字说 0 人但图片里有人 / 图文不符**：这是图片 URL 被缓存的旧快照。确认 `dailyPush` 上传的文件名带内容哈希（见「推送图片的缓存机制」），不要改回固定文件名；重新部署 `dailyPush` 后再推送。
- **QQ 拿不到 group_openid**：确认回调地址公网可访问、已在 QQ 开放平台订阅群事件，并把机器人移出群后重新拉入触发 `GROUP_ADD_ROBOT` 事件。

---

## 开源许可

本项目可自由使用与修改。示例名单、班级名均为虚拟数据，不含任何真实个人信息。
