# Trae CN 粘贴回调 URL：Fork 与可安装交付

适用 magpie `0.1.6651`。本仓库可直接通过 GitHub spec 安装：

- 安装 spec：`github:edgeo/magpie-invite-trae-auth`
- 包名/版本：`magpie-invite-trae-auth@0.2.82-local.1`
- 上游：`@magpie-community/opencode-trae-auth@0.2.82`（MIT，来源
  `magpie-community/plugins` 的 `packages/trae`）
- provider id 保持不变：`trae-cn`、`trae-global`
- 来源与改动记录：`FORK.md`、`LICENSE`、`README.md`

## 厂商限制：回调 URL 不能携带 query、额外 path 或 fragment

真实 Chromium 访问 `trae.cn` 已验证：`auth_callback_url` 必须精确为
`http://127.0.0.1:<随机端口>/authorize`。一旦追加 `?state=...`、改成
`/teststate`、追加 `#fragment` 或任何其他 query，Trae 授权页都会直接显示
“登录失败 网络错误，请刷新页面重试”，无法进入豆包/飞书登录页；去掉 query
后恢复为精确 `/authorize` 即可正常跳转。

因此 **Trae CN 无法在回调 URL 中携带 OAuth `state`**。fork 不再生成或要求
`state`，而是保留精确回调校验、一次性 claim 和随机 loopback 端口约束。
依赖 OAuth `state` 的调用方或渠道不能向 Trae CN 的登录流程强加 `state`；
其他支持并强制 `state` 的渠道保持原样。

## 是否支持粘贴回调 URL

**支持。** 完整链路如下：

1. 调用方发起 Trae CN 登录后，插件启动本机临时监听器，并在授权 URL 的
   `auth_callback_url` 中放入精确地址
   `http://127.0.0.1:<随机端口>/authorize`（无 query）。magpie 识别 loopback
   回调端口后，会让 sign-in 状态带 `pasteCallback: true`。
2. 用户在远端浏览器完成 Trae 授权，浏览器最终跳到本机地址
   `http://127.0.0.1:<端口>/authorize?userJwt=...`。该地址不需要在用户电脑上打开，
   用户复制地址栏里的**完整回调 URL**，粘贴回调用方页面。
3. 调用方将粘贴的地址提交给 magpie 的
   `POST /api/signin/{id}/callback`，请求体为 `{"url":"<完整回调 URL>"}`。
   magpie 先确认 loopback 端口属于当前 sign-in，再从服务器本机向该端口回放 HTTP GET。
4. fork 在进入 `signedIn()` 换 token 前严格校验回调、设置一次性 claim，校验通过后由
   插件返回 OAuth 结果；**token 只由 magpie host 写入 `plugin-auth.json`**。调用方、
   页面和浏览器只看到 sign-in 状态与账号名，拿不到 access/refresh token。

因此 fork 负责“接收回放 + 校验 + 一次性 claim + 换 token”，magpie 负责“识别
pasteCallback + 端口归属校验 + 回放 + 保存 token”，转发粘贴回调的调用方负责将请求
绑定到预期 sign-in 并展示粘贴框与轮询结果。

## Fork 内容、校验行为与安全依据

仓库根目录是 0.2.82 的完整可加载源码，包含：

- `index.mjs`（已应用补丁）、`opencode.mjs`（`main`，magpie/OpenCode 1.x 的插件导出）、
  `opencode2.mjs`（`exports["."]`，OpenCode 2.x 适配）
- `package.json`、`LICENSE`、`FORK.md` 和带 fork 声明的上游 `README.md`
- `test/callback.test.mjs`、`spike/test-trae-callback-patch.mjs`、
  `scripts/verify-magpie-load.mjs`

补丁对应 `patches/opencode-trae-auth-0.2.82-state-callback.patch`（文件名沿用历史
命名，内容已改为精确回调，不再注入 `state`），行为为：

- `auth_callback_url` 精确为本次随机端口上的 `http://127.0.0.1:<port>/authorize`，
  不附 query、额外 path 或 fragment；
- 要求 scheme 精确为 `http:`、主机和端口精确等于本次的 `127.0.0.1:<port>`、path 精确为
  `/authorize`，并校验 HTTP `Host` 头；拒绝 protocol-relative 和绝对 `https:`/`ftp:`
  目标；
- 拒绝任何重复查询参数；拒绝总 URL 超过 32 KiB、单个参数值超过 16 KiB、
  `error_description` 超过 2 KiB；
- 校验在 `signedIn()` 和任何 token 交换之前完成；合法回调在 `await signedIn()` 前设置
  一次性 `claimed`，并发第二个请求直接返回 `This sign-in is over`，不会重复兑换 token；
- 错误回调以 `failed` 结束；保留超时与关闭监听器行为；
- 插件不记录回调 URL 或 token。错误回调、无 token 和成功路径都不由插件写认证文件。

安全依据（在无法携带 OAuth `state` 的厂商限制下）：

- 每次登录使用新的随机 loopback 端口；
- magpie 粘贴回放时校验回调端口属于本次 sign-in；
- fork 校验精确回调地址，并在进入 `signedIn()` 前执行一次性 claim；
- 转发粘贴回调的调用方校验请求与预期 sign-in 的绑定以及 sign-in 当前状态，只在该
  sign-in 上下文内转发回调。

残余风险：登录窗口内，本机其他进程若发现该短期 loopback 端口，可能抢先提交一个合法
Trae 回调。该风险与“仅 loopback、本机进程/浏览器可视为可信”的威胁模型一致；不要把服务
部署在共享或不可信主机上。Trae 不接受带 query/path/fragment 的回调 URL 是厂商限制，不能
通过放松本地校验弥补。

无效回调和结果对应关系：

| 输入 | 插件结果 |
|---|---|
| 错误 scheme/host/port/path，protocol-relative，重复或超长参数 | HTTP `400`，明文原因；sign-in 保持 waiting，可用完整 URL 重试，不写 token |
| `error` 回调 | HTTP `200` 错误页，同时 `callback()` 解析为 `{type:"failed", error}`；不写 token |
| 合法精确回调但缺 token | HTTP `200` 页面 `Nothing to sign in with`；保持 waiting 以便重试，不写 token |
| 合法精确回调 + token | 进入上游 `signedIn()`；成功后返回 OAuth 结果给 magpie host，由 host 保存 token；重复请求返回 `This sign-in is over` |

## 安装与切换（手动执行）

这些命令会修改本机 magpie 配置；自动化验证不会执行它们，也不会碰现有配置目录。

```sh
# 1. 从 GitHub 安装 fork（保留运行时入口与 exports）
magpie plugin add github:edgeo/magpie-invite-trae-auth

# 2. 停用原 npm 包，避免两份插件同时提供 trae-cn/trae-global
magpie plugin off @magpie-community/opencode-trae-auth

# 3. 明确指定由 fork 服务 trae-cn（如同时用国际站，再执行 trae-global）
magpie plugin use github:edgeo/magpie-invite-trae-auth trae-cn
# magpie plugin use github:edgeo/magpie-invite-trae-auth trae-global

# 4. 检查：fork 为 on，原 npm 包为 off，trae-cn 只由 fork 提供
magpie plugin list
```

注意：

- `magpie plugin add` 后，以 `magpie plugin list` 显示的条目 spec 为准；如果列表对 Git
  spec 做了归一化或固定到 commit，`plugin use`/`off`/`rm` 使用列表显示的完整 spec。
- 如果原包在 `plugin list` 中显示的是其他版本 spec，按包名执行
  `magpie plugin off @magpie-community/opencode-trae-auth` 仍会匹配；若列表显示不一致，
  改用该条目的完整 spec。
- 同时安装两份时，magpie 会显示其中一个负责服务、另一个“also signed in to”；先停用原 npm
  包，再用 `plugin use` 固定 fork，避免登录时落到上游未校验版本。
- 更新仓库后，按 magpie 的插件更新流程处理（`magpie plugin update` 或重新执行
  `magpie plugin add`），再重启 magpie（桌面端或 `magpie web`），并重新跑下方验证。

## 自动化验证

完整无网络回调测试（Node 22+）：

```sh
node --test test/callback.test.mjs
```

覆盖元数据/入口导出、回调地址精确无 query、错误 scheme/host/port/path、
protocol-relative、重复/超长参数、无 token、`error` 回调、不落盘/不打印日志，以及并发
合法回调一次性 claim。

spike 测试：

```sh
node spike/test-trae-callback-patch.mjs index.mjs
```

验证回调地址精确为 `http://127.0.0.1:<port>/authorize`；错误 scheme/path/Host/port、
重复参数、超长参数均为 `400`；无 token 为 `200 Nothing to sign in with`；
`error` 回调完成 `{type:"failed", error:"test denied"}`。

隔离 magpie 加载验证（独立 `XDG_CONFIG_HOME`、临时 `HOME` 和动态 loopback 端口）：

```sh
node scripts/verify-magpie-load.mjs
```

脚本直接使用仓库根目录作为本地 `PACKAGE_DIR`，不会修改现有 magpie 配置。它会优先使用
`MAGPIE_BUN`；未设置时在 `$XDG_CONFIG_HOME/magpie/runtimes/bun`（未设置
`XDG_CONFIG_HOME` 时为 `~/.config/magpie/runtimes/bun`）中查找最新的 `magpie-bun`
（Windows 为 `magpie-bun.exe`）。可用 `MAGPIE_BIN` 指定 magpie 可执行文件。

脚本会在隔离目录中执行 `plugin add` 和 `plugin use`，启动临时 `magpie web`，并断言：

- `/api/plugins` 中存在该仓库根目录条目，版本为 `0.2.82-local.1`，providers 为
  `Trae CN` / `Trae Global`；
- `/api/providers` 的 `plugins[]` 中 `id: "trae-cn"` 和 `id: "trae-global"` 的 `spec`
  都指向仓库根目录，且 `signedIn: false`；
- 进程退出后自动清理临时配置与端口。

补丁可复现性检查（不修改本机安装包）：

```sh
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
npm pack @magpie-community/opencode-trae-auth@0.2.82 --pack-destination "$TMP"
tar -xzf "$TMP"/magpie-community-opencode-trae-auth-0.2.82.tgz -C "$TMP" --strip-components=1
patch -d "$TMP" -p1 < patches/opencode-trae-auth-0.2.82-state-callback.patch
cmp "$TMP/index.mjs" index.mjs
```

`cmp` 无输出表示 fork 的 `index.mjs` 与补丁在上游 0.2.82 上的结果逐字节一致。

## 回滚

保留现有账号数据，不要把 `plugin-auth.json` 当作回滚文件手工编辑。

回到原 npm 包（原包仍是 0.2.82 时最直接）：

```sh
magpie plugin off github:edgeo/magpie-invite-trae-auth
magpie plugin on @magpie-community/opencode-trae-auth
magpie plugin use @magpie-community/opencode-trae-auth trae-cn
magpie plugin rm github:edgeo/magpie-invite-trae-auth
magpie plugin list
```

如果原先没有安装原包，先删除 fork，再安装原版本并确认 provider：

```sh
magpie plugin rm github:edgeo/magpie-invite-trae-auth
magpie plugin add @magpie-community/opencode-trae-auth@0.2.82
magpie plugin use @magpie-community/opencode-trae-auth trae-cn
magpie plugin list
```

回滚后重启 magpie，确认 `trae-cn` 不再显示由 fork 提供；若 magpie 未自动关联旧账号，按正常
流程重新登录即可。回滚命令不会删除 `plugin-auth.json` 或其他 magpie 数据。

## 真实账号验收（上线前必做）

以下项目**尚未在真实 Trae CN 账号上验证**；本地测试只覆盖无网络回调行为。真实测试时不要
把完整 URL、`userJwt` 或 token 写入日志、工单或截图。

1. **授权页必须能打开。** 发起 Trae CN 登录，确认 sign-in 状态带
   `pasteCallback: true`。确认 `auth_callback_url` 精确为
   `http://127.0.0.1:<port>/authorize`，没有任何 query、额外 path 或 fragment；在浏览器中
   应正常进入豆包/飞书登录页，而不是“登录失败 网络错误，请刷新页面重试”。
2. **确认精确回调地址。** 完成授权后，浏览器最终跳到
   `http://127.0.0.1:<port>/authorize?userJwt=...`；回调没有 `state` 是预期行为。若 Trae
   改变了回调 path 或要求其他 query，应停止上线验收并重新评估，而不是恢复 `?state=`。
3. **粘贴/回放闭环。** 把完整回调 URL 提交给
   `POST /api/signin/{id}/callback`，应返回 `204`，sign-in 从 `waiting` 变为 `done`，账号
   出现在 magpie 供应商列表；调用方和页面不应收到或展示 token。token 只应存在于 magpie
   的 `plugin-auth.json`。
4. **错误路径复核。** 篡改一次回调 path/host/port 或重复参数后提交，应为 `400` 且不产生
   账号；带 `error=access_denied` 的回调应使 sign-in 变为 `failed`。检查 magpie 与调用方
   日志，确认没有完整回调 URL 或 token。
5. **并发与一次性。** 对同一 sign-in 并发提交两个合法回调，只应有一次 token 交换；第二个
   请求应返回 `This sign-in is over`，不能产生重复账号。
6. **企业登录路径。** 若需要 Trae CN 企业账号，单独重复以上步骤；企业授权入口和回调字段
   与个人版不同，也需要真实账号确认。

## 维护说明

- 上游更新时，先替换 0.2.82 文件/元数据，再重放
  `patches/opencode-trae-auth-0.2.82-state-callback.patch`，必须重新跑回调测试、spike 测试
  和隔离 magpie 加载验证。
- 不要直接改 magpie 的 `node_modules`；那会被更新覆盖，也无法在 diff 中审计。本仓库保留
  完整 fork、补丁和测试，通过 GitHub spec 安装。
