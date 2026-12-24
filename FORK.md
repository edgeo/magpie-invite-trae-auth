# Fork provenance

- Upstream package: `@magpie-community/opencode-trae-auth@0.2.82`
- Upstream source: <https://github.com/magpie-community/plugins> (`packages/trae`)
- Upstream license: MIT (preserved in `LICENSE`)
- This package: `magpie-invite-trae-auth@0.2.82-local.1`
- Repository: <https://github.com/edgeo/magpie-invite-trae-auth>
- Vendored from the installed 0.2.82 package on 2026-12-22

## Changes from upstream

`index.mjs` carries the Trae CN paste-callback patch documented in
`patches/opencode-trae-auth-0.2.82-state-callback.patch` (the file name is
kept for historical link compatibility; it no longer adds a `state`):

- Keep `auth_callback_url` exactly
  `http://127.0.0.1:<random-port>/authorize`, with no query, path suffix, or
  fragment. Trae's authorization page rejects a callback URL containing
  `?state=` with “登录失败 网络错误，请刷新页面重试” and will not show the
  login page.
- Validate the callback's scheme (`http:`), exact `127.0.0.1:<port>`
  authority and Host header, exact `/authorize` path, absence of repeated
  query parameters, and bounded URL/parameter sizes before any token
  handling.
- Reject protocol-relative and non-HTTP absolute callback targets. Return an
  explicit 400 for invalid callbacks; `error` callbacks finish the sign-in as
  failed; tokenless callbacks keep the sign-in open.
- Claim a valid callback once, before awaiting `signedIn()`, so concurrent
  requests cannot exchange the token twice.
- Keep `trae-cn` and `trae-global` provider ids unchanged.
- Do not log callback URLs or tokens.

## Security boundary and residual risk

Trae CN does not accept any query, alternate path, or fragment in
`auth_callback_url`, so classic OAuth `state` cannot be carried in that URL.
The security boundary is instead:

- Each sign-in listens on a fresh random loopback port; Magpie's paste replay
  validates that the submitted callback port belongs to that sign-in.
- The fork validates the exact callback target and performs a one-time claim
  before entering `signedIn()`.
- Any host or application that forwards a pasted callback to Magpie must bind
  the request to the intended sign-in and validate that binding before
  forwarding the callback.

Residual risk: another local process that discovers the short-lived loopback
port during the sign-in window could race a valid callback. This is accepted
only under a same-host trusted-process threat model; do not expose or run the
flow on a shared or untrusted host. The absence of OAuth state in the vendor
callback URL is a vendor URL restriction, not an intentional weakening of the
plugin checks.

The package name and version are changed only to prevent Bun from resolving
the fork as the upstream npm package. `opencode.mjs`, `opencode2.mjs`, and the
body of the upstream `README.md` are unchanged; a fork notice is prepended to
the README. Tests and the isolated magpie loader check live under `test/` and
`scripts/`.

## Updating from upstream

Replace the vendored files from a new upstream release, reapply
`patches/opencode-trae-auth-0.2.82-state-callback.patch` (rebased if needed),
and rerun:

```sh
node --test test/callback.test.mjs
node spike/test-trae-callback-patch.mjs index.mjs
node scripts/verify-magpie-load.mjs
```
