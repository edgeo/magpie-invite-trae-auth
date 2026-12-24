import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const entry = process.argv[2];
if (!entry) {
  console.error("usage: node spike/test-trae-callback-patch.mjs <patched-opencode-trae-auth/index.mjs>");
  process.exit(2);
}

const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-invite-trae-test-"));
process.env.HOME = isolatedHome;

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

let exitCode = 0;
try {
  const module = await import(pathToFileURL(path.resolve(entry)).href);
  const plugin = await module.TraeCNAuthPlugin({});
  const flow = await plugin.auth.methods[0].authorize({});
  const authorizeURL = new URL(flow.url);
  const callback = new URL(authorizeURL.searchParams.get("auth_callback_url"));

  assert.equal(callback.protocol, "http:");
  assert.equal(callback.hostname, "127.0.0.1");
  assert.equal(callback.pathname, "/authorize");
  assert.equal(callback.search, "");
  assert.equal(callback.href, `http://127.0.0.1:${callback.port}/authorize`);

  const port = Number(callback.port);
  const base = "/authorize";
  const wrongSchema = await get(port, `https://${callback.host}${base}`, callback.host);
  const wrongPath = await get(port, "/other", callback.host);
  const wrongPathSuffix = await get(port, "/authorize/extra", callback.host);
  const wrongHost = await get(port, base, "evil.invalid");
  const wrongPort = await get(port, base, `127.0.0.1:${port + 1}`);
  const duplicateParam = await get(port, `${base}?foo=1&foo=2`, callback.host);
  const oversizedParam = await get(port, `${base}?userJwt=${"x".repeat(16 * 1024 + 1)}`, callback.host);
  const noToken = await get(port, base, callback.host);
  const denied = await get(port, `${base}?error=access_denied&error_description=test%20denied`, callback.host);
  const result = await flow.callback();

  assert.equal(wrongSchema.status, 400);
  assert.equal(wrongPath.status, 400);
  assert.equal(wrongPathSuffix.status, 400);
  assert.equal(wrongHost.status, 400);
  assert.equal(wrongPort.status, 400);
  assert.equal(duplicateParam.status, 400);
  assert.equal(oversizedParam.status, 400);
  assert.equal(noToken.status, 200);
  assert.match(noToken.body, /Nothing to sign in with/);
  assert.equal(denied.status, 200);
  assert.match(denied.body, /Sign-in didn't finish/);
  assert.deepEqual(result, { type: "failed", error: "test denied" });

  console.log(JSON.stringify({
    callbackIsExact: true,
    wrongSchemaStatus: wrongSchema.status,
    wrongPathStatus: wrongPath.status,
    wrongPathSuffixStatus: wrongPathSuffix.status,
    wrongHostStatus: wrongHost.status,
    wrongPortStatus: wrongPort.status,
    duplicateParamStatus: duplicateParam.status,
    oversizedParamStatus: oversizedParam.status,
    noTokenStatus: noToken.status,
    deniedStatus: denied.status,
    finished: result,
  }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  exitCode = 1;
} finally {
  fs.rmSync(isolatedHome, { recursive: true, force: true });
}

setTimeout(() => process.exit(exitCode), 100);
