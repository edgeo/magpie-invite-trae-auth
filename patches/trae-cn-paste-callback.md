# Trae CN 粘贴回调 URL：补丁说明

目标包：`@magpie-community/opencode-trae-auth@0.2.82`。本目录的
`opencode-trae-auth-0.2.82-state-callback.patch`（文件名沿用历史命名，内容已改为精确
回调，不再添加 `state`）是经过本地无网络测试的回调加固补丁；完整 fork、安装/切换、
验证与回滚命令见 [`docs/trae-cn-paste-callback.md`](../docs/trae-cn-paste-callback.md)，
可加载源码位于本仓库根目录。

## 为什么需要补丁

0.2.82 的 `browserSignIn()` 已经会启动 `127.0.0.1:<随机端口>` 的 HTTP 监听，路径只处理
`/authorize`（`index.mjs:1091-1171`）。magpie 0.1.6651 会自动识别授权 URL 里的
`auth_callback_url` 端口（`internal/provider/pluginsignin_paste.go:35-49`），在用户粘贴
远端浏览器的回调地址时，把 URL 指回本机该端口（`openPastedCallback`，同文件 105-143）。
因此“用户在远端浏览器完成登录 → 复制最终地址 → 提交粘贴回调 → magpie 服务端调用
`POST /api/signin/{id}/callback`”这条链路在 0.1.6651 上已经成立。

上游插件生成的回调地址缺少严格校验：`/authorize` 不检查 scheme/host/port/path、
Host 头、重复参数或尺寸，也不防并发重复兑换。补丁在进入 `signedIn()` 前加入：

- 回调 URL 精确为 `http://127.0.0.1:<本次随机端口>/authorize`，不添加 query、额外
  path 或 fragment；
- 校验 scheme 为 `http:`、authority 精确等于本次 `127.0.0.1:<port>`、path 精确为
  `/authorize`，并校验 Host 头；拒绝 protocol-relative 和 `https:`/`ftp:` 等目标；
- 任何查询参数都不允许重复；URL 总长上限 32 KiB、单值上限 16 KiB，
  `error_description` 上限 2 KiB；
- 合法回调在 `await signedIn()` 前设置一次性 `claimed`，并发第二请求返回
  `This sign-in is over`，不重复换 token；
- token 仍由插件返回给 magpie host，经 `client.auth.set` 写入 `plugin-auth.json`，
  调用方永远拿不到 token。

## 为什么不能携带 state

真实 Chromium 访问 `trae.cn` 验证：只要 `auth_callback_url` 带有 `?state=...`、额外
path（如 `/teststate`）或 `#fragment`，Trae 授权页就显示“登录失败 网络错误，请刷新页面
重试”；精确的 `http://127.0.0.1:<port>/authorize` 则正常跳转到豆包/飞书登录页。

因此回调 URL 不携带 OAuth `state`。安全依据改为：每次登录随机 loopback 端口 +
magpie 粘贴回放校验端口属于本次 sign-in + 插件严格回调校验与一次性 claim + 调用方
对预期 sign-in 的绑定。残余风险是登录窗口内本机其他进程可能发现并抢占该短期
端口，这属于“本机进程/浏览器可信”的既有边界；详细威胁模型与残余风险见
[`docs/trae-cn-paste-callback.md`](../docs/trae-cn-paste-callback.md) 与
[`FORK.md`](../FORK.md)。

## 安装选择：通过 GitHub spec 安装 fork

采用本 fork，不在 `plugins.json` 指向的原包上直接改 `node_modules`。本仓库根目录就是
完整可加载的 fork：

1. fork 包名为 `magpie-invite-trae-auth@0.2.82-local.1`，provider id 仍是
   `trae-cn`/`trae-global`，`main`/`exports` 与上游入口保持兼容。
2. 通过 `magpie plugin add github:edgeo/magpie-invite-trae-auth` 安装该 fork，并停用同
   provider 的原 npm 包，避免两个插件同时竞争；具体命令与验证见
   [`docs/trae-cn-paste-callback.md`](../docs/trae-cn-paste-callback.md)。
3. 升级上游时重新应用补丁并跑验证；不能把补丁直接打到每次更新都会覆盖的依赖目录。

补丁测试：

```sh
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
npm pack @magpie-community/opencode-trae-auth@0.2.82 --pack-destination "$TMP"
tar -xzf "$TMP"/magpie-community-opencode-trae-auth-0.2.82.tgz -C "$TMP" --strip-components=1
patch -d "$TMP" -p1 < patches/opencode-trae-auth-0.2.82-state-callback.patch
node spike/test-trae-callback-patch.mjs "$TMP/index.mjs"
```

测试只调用 `authorize()` 并请求本地临时监听端口，不访问 Trae，不登录任何账号；覆盖精确
回调地址、错误 scheme/host/port/path、重复/超长参数、缺少 token 和 `error` 回调。

## 上线前必须验证的未知项

真实 Trae CN 授权页是否接受精确回调地址并完成回放，必须在真实账号上验证；本仓库已用
真实 Chromium 验证“精确回调可进入登录页、带 query/path/fragment 会报错”。若 Trae 将来
改变回调 path 或要求其他格式，应停止上线验收并重新评估，不能恢复 `?state=`。其余未做
真实账号测试的项目见 [`docs/trae-cn-paste-callback.md`](../docs/trae-cn-paste-callback.md)
的「真实账号验收」以及 [`FORK.md`](../FORK.md) 的「Security boundary and residual risk」。
