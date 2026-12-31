# Echo · 站主登录、单向邀请制与公网部署

Echo 采用**单站主 + 不可裂变邀请制**：默认没有密码，未设置站主密码时全站锁定，网页上不提供公开注册或站主初始化入口。模型 API Key、聊天昵称和账号密码是三件不同的事。

## 部署前

- 如果旧版已暴露公网，请先在反向代理或防火墙限制访问，核查模型服务商的调用记录和保存的接口；发现异常请停用相关密钥并更换。上线前停止旧进程，不要让无认证的旧端口继续对外服务。
- 需要 Node.js 22.13+。预构建包已含 `dist/` 和 Node 服务端，直接解压到**不对外提供静态文件**的独立目录即可，无需安装前端依赖。源码部署则先执行 `npm ci`、`npm run build`。
- 使用单个 Node 进程。站主登录、邀请制与模型加密配置均支持 Windows 和 Linux（使用跨平台 `AES-256-GCM` 与独立 `profiles.key`；旧版 Windows DPAPI 配置在原 Windows 账户首次启动时会自动迁移）。
- 升级时保留 `.env` 和权限受限的 `.echo-local/`，不要覆盖或公开这两个位置。该目录保存站主验证文件（`owner.json`）、成员与邀请记录（`users.json`、`invites.json`）、持久化会话哈希（`sessions.json`）以及按用户隔离的模型配置（`profiles.key`、`profiles.bin`、`profiles/`）。容器部署需要持久化此目录。

## 初始化和启动

1. 进入部署目录，使用运行 Echo 服务的系统账号，在交互终端运行 `npm run owner:init`。Windows PowerShell 可使用 `npm.cmd run owner:init`。输入两次 15–256 个字符的独立强密码（输入时不回显），站主账号固定为 `admin`。初始化不会覆盖现有站主。
2. 在项目目录创建或编辑 `.env`，替换为自己的域名。不要将密码写入此文件。

```dotenv
PORT=4317
PUBLIC_ORIGIN=https://echo.example.com
```

3. 用 `npm start` 启动，或让进程管理器以项目目录为工作目录运行 `node server.mjs`。不要在公网使用 `npm run dev` 或 `Start-Echo.cmd`。Node 始终仅监听 `127.0.0.1`，公网流量通过同主机的 HTTPS 反向代理。仅本机使用时不要设置 `PUBLIC_ORIGIN`，直接访问 `http://127.0.0.1:4317/`。
4. 在已有证书的 HTTPS 站点中配置反向代理。浏览器访问的协议、主机和非默认端口要与 `PUBLIC_ORIGIN` 完全一致；目前仅支持域名根路径。HTTP 入口应直接跳转到 HTTPS。**包括 `/`、静态资源、`/api/` 在内的所有路径都要交给 Node，不能只上传 dist，不能用静态站点规则或 CDN 缓存绕开登录。**

### Nginx 示例

将下面内容放入对应域名的 HTTPS `server` 块中。替换现有静态站点的 `location /`，移除优先匹配的静态资源、缓存及 API 改写规则。不要改写 `Origin`。如果选择其他代理，也应保留外部 Host，由受信代理覆盖协议头和真实客户端地址。

```nginx
location / {
    proxy_pass http://127.0.0.1:4317;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 310s;
    client_max_body_size 12m;
}
```

若浏览器出现 403，请检查是否保留了域名 Host（含非默认端口）、传入了 `X-Forwarded-Proto: https`、`PUBLIC_ORIGIN` 是正确的 HTTPS 根地址，并确认重启了新版 Node 进程。不要通过移除校验解决问题。

## 邀请机制与隔离说明

- **仅站主单向邀请（禁止裂变）**：站主登录后，在「个人设置 → 邀请管理」生成邀请码或一键复制邀请链接（默认 1 次有效、7 天过期，可设备注或随时撤销）。服务端只存邀请码的 SHA-256 哈希。受邀成员没有邀请管理入口，后端也对所有 `/api/admin/*` 接口强制校验站主身份。
- **成员独立配置 API Key**：每位成员登录 Echo 后在自己的「个人设置」中添加自己的模型接口与密钥。服务端按用户 ID 物理隔离加密存储，任何账号都无法查看或调用他人的密钥；普通成员配置自定义中转时仅允许公网 HTTPS 服务，禁止访问本机回环或内网地址。
- **浏览器本地数据按账号隔离**：站主沿用原有浏览器数据库 `echo.studio`，受邀成员自动隔离到 `echo.studio.u.<userId>`，防止同浏览器切换账号串记录。可在「个人设置 → 本地数据备份」随时导出或恢复 JSON 备份。

## 验收和恢复

- 如曾启用 CDN，清除旧缓存。使用浏览器无痕窗口打开站点，应看到「账号登录 / 邀请码注册」。登录前访问同域 `/api/models` 应返回 HTTP 401，不能显示模型列表。
- 用 `admin` 和站主密码登录；勾选「记住此设备」可保持 14 天滑动免登录（默认 12 小时），会话哈希持久化在 `.echo-local/sessions.json`，服务重启不掉线。
- 站主与成员均可在「个人设置 → 安全」中在线修改密码、查看在线设备并下线其他设备。会话过期时页面会弹出重新验证窗口，保留当前草稿和未保存内容。
- 站主忘记密码或需要强制吊销全部站主会话：在**服务器部署目录**运行 `npm run owner:reset`，设置新密码。成员忘记密码或需封禁：由站主在「个人设置 → 邀请管理 → 成员」中一键重置临时密码或停用账号（即时踢下线）。
- 登录保护网页与服务端接口，不提供跨设备云同步。务必使用受信设备和独立域名，重要聊天与相册请定期使用设置中的「导出备份」。
