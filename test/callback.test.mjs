import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-invite-trae-fork-test-"));

process.env.HOME = isolatedHome;
process.env.XDG_CONFIG_HOME = path.join(isolatedHome, "config");
process.env.XDG_CACHE_HOME = path.join(isolatedHome, "cache");
process.env.XDG_DATA_HOME = path.join(isolatedHome, "data");

function get(port, requestPath, host) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: requestPath,
        method: "GET",
        headers: { Host: host },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode, body }));
      },
    );
    request.on("error", reject);
    request.end();
  });
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    return entry.isDirectory() ? [target, ...listFiles(target)] : [target];
  });
}

async function pending(promise, milliseconds = 100) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve("pending"), milliseconds);
  });
  try {
    return await Promise.race([promise.then((result) => ({ settled: result })), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

after(() => {
  fs.rmSync(isolatedHome, { recursive: true, force: true });
});

test("package metadata and plugin exports stay compatible", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8"));
  assert.equal(pkg.name, "magpie-invite-trae-auth");
  assert.equal(pkg.version, "0.2.82-local.1");
  assert.equal(pkg.main, "./opencode.mjs");
  assert.deepEqual(pkg.exports, { ".": "./opencode2.mjs" });
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.repository.url, "https://github.com/edgeo/magpie-invite-trae-auth.git");
  assert.equal(pkg.repository.directory, undefined);
  assert.match(fs.readFileSync(path.join(PACKAGE_DIR, "LICENSE"), "utf8"), /^MIT License/);
  assert.match(fs.readFileSync(path.join(PACKAGE_DIR, "FORK.md"), "utf8"), /0\.2\.82/);
  assert.match(fs.readFileSync(path.join(PACKAGE_DIR, "FORK.md"), "utf8"), /magpie-community\/plugins/);

  const [core, v1, v2] = await Promise.all([
    import(pathToFileURL(path.join(PACKAGE_DIR, "index.mjs")).href),
    import(pathToFileURL(path.join(PACKAGE_DIR, "opencode.mjs")).href),
    import(pathToFileURL(path.join(PACKAGE_DIR, "opencode2.mjs")).href),
  ]);
  assert.equal(v1.TraeCNAuthPlugin, core.TraeCNAuthPlugin);
  assert.equal(v1.TraeGlobalAuthPlugin, core.TraeGlobalAuthPlugin);
  assert.equal(v2.default.id, pkg.name);
  assert.equal(typeof v2.default.setup, "function");

  const cn = await core.TraeCNAuthPlugin({});
  const global = await core.TraeGlobalAuthPlugin({});
  assert.equal(cn.provider.id, "trae-cn");
  assert.equal(global.provider.id, "trae-global");
});

test("exact callback URL is required and rejects unsafe requests", async () => {
  const filesBefore = listFiles(isolatedHome);
  const logged = [];
  const originalConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
  };
  console.log = (...args) => logged.push(args.map(String).join(" "));
  console.warn = (...args) => logged.push(args.map(String).join(" "));
  console.error = (...args) => logged.push(args.map(String).join(" "));

  try {
    const { TraeCNAuthPlugin } = await import(pathToFileURL(path.join(PACKAGE_DIR, "index.mjs")).href);
    const plugin = await TraeCNAuthPlugin({});
    const flow = await plugin.auth.methods[0].authorize({});
    const authorizeURL = new URL(flow.url);
    const callbacks = authorizeURL.searchParams.getAll("auth_callback_url");
    assert.equal(callbacks.length, 1);

    const callback = new URL(callbacks[0]);
    const host = callback.host;
    const port = Number(callback.port);
    const base = "/authorize";

    assert.equal(callback.protocol, "http:");
    assert.equal(callback.hostname, "127.0.0.1");
    assert.equal(callback.pathname, "/authorize");
    assert.equal(callback.search, "");
    assert.equal(callbacks[0], `http://127.0.0.1:${port}/authorize`);

    const cases = [
      ["wrong path", "/other", host, 400, /not from this sign-in/],
      ["wrong path suffix", "/authorize/extra", host, 400, /not from this sign-in/],
      ["wrong host", base, "evil.invalid", 400, /not from this sign-in/],
      ["wrong port", base, `127.0.0.1:${port + 1}`, 400, /not from this sign-in/],
      ["https absolute target", `https://${host}${base}`, host, 400, /not from this sign-in/],
      ["ftp absolute target", `ftp://${host}${base}`, host, 400, /not from this sign-in/],
      ["protocol-relative target", `//${host}${base}`, host, 400, /not valid/],
      ["duplicate known parameter", `${base}?userJwt=one&userJwt=two`, host, 400, /repeated userJwt/],
      ["duplicate unknown parameter", `${base}?foo=1&foo=2`, host, 400, /repeated foo/],
      ["duplicate state parameter", `${base}?state=one&state=two`, host, 400, /repeated state/],
      ["oversized error description", `${base}?error=access_denied&error_description=${"x".repeat(2049)}`, host, 400, /error is too long/],
      ["oversized parameter", `${base}?userInfo=${"x".repeat(16 * 1024 + 1)}`, host, 400, /userInfo is too long/],
      ["oversized callback URL", `${base}?pad=${"x".repeat(32 * 1024)}`, host, 400, /address is too long/],
    ];

    for (const [name, requestPath, requestHost, status, body] of cases) {
      const response = await get(port, requestPath, requestHost);
      assert.equal(response.status, status, name);
      assert.match(response.body, body, name);
    }

    assert.equal(await pending(flow.callback()), "pending", "invalid callbacks must not end the sign-in");

    const noToken = await get(port, base, host);
    assert.equal(noToken.status, 200);
    assert.match(noToken.body, /Nothing to sign in with/);
    assert.equal(await pending(flow.callback()), "pending", "a tokenless callback must keep the sign-in open");

    const denied = await get(
      port,
      `${base}?error=access_denied&error_description=test%20denied%20token%3DDO_NOT_LOG_ME`,
      host,
    );
    assert.equal(denied.status, 200);
    assert.match(denied.body, /Sign-in didn't finish/);
    const result = await flow.callback();
    assert.deepEqual(result, { type: "failed", error: "test denied token=DO_NOT_LOG_ME" });

    const replay = await get(port, base, host);
    assert.equal(replay.status, 200);
    assert.match(replay.body, /This sign-in is over/);

    assert.deepEqual(listFiles(isolatedHome), filesBefore, "callback failures must not persist credentials");
    assert.deepEqual(logged, [], "callback URLs and tokens must not be logged");
  } finally {
    console.log = originalConsole.log;
    console.warn = originalConsole.warn;
    console.error = originalConsole.error;
  }
});

test("concurrent valid callbacks claim the sign-in once", async () => {
  const originalFetch = globalThis.fetch;
  let releaseFetch;
  let fetchEntered;
  const entered = new Promise((resolve) => {
    fetchEntered = resolve;
  });
  const gate = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  globalThis.fetch = async () => {
    fetchEntered();
    return gate;
  };
  try {
    const { TraeCNAuthPlugin } = await import(pathToFileURL(path.join(PACKAGE_DIR, "index.mjs")).href);
    const plugin = await TraeCNAuthPlugin({});
    const flow = await plugin.auth.methods[0].authorize({});
    const callback = new URL(new URL(flow.url).searchParams.get("auth_callback_url"));
    assert.equal(callback.href, `http://127.0.0.1:${callback.port}/authorize`);
    const userJwt = encodeURIComponent(JSON.stringify({
      Token: "token-one",
      RefreshToken: "refresh-one",
      TokenExpireAt: Math.floor(Date.now() / 1000) + 3600,
      RefreshExpireAt: Math.floor(Date.now() / 1000) + 86400,
    }));
    const userInfo = encodeURIComponent(JSON.stringify({
      UserID: "uid-one",
      ScreenName: "tester",
    }));
    const validPath = `/authorize?userJwt=${userJwt}&userInfo=${userInfo}`;

    const firstRequest = get(Number(callback.port), validPath, callback.host);
    await entered;
    const second = await get(Number(callback.port), validPath, callback.host);
    assert.equal(second.status, 200);
    assert.match(second.body, /This sign-in is over/);

    releaseFetch(new Response(JSON.stringify({
      Result: {
        Token: "token-bound",
        RefreshToken: "refresh-one",
        TokenExpireAt: Math.floor(Date.now() / 1000) + 3600,
      },
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const first = await firstRequest;
    assert.equal(first.status, 200);
    assert.match(first.body, /You're signed in/);
    const result = await flow.callback();
    assert.equal(result.type, "success");
    assert.equal(result.access, "token-bound");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
