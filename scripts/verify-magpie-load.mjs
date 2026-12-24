import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(HERE, "..");
const MAGPIE = process.env.MAGPIE_BIN || "magpie";
const EXPECTED_VERSION = "0.2.82-local.1";
const FORBIDDEN_PORTS = new Set([3425, 3430]);

function findBun() {
  if (process.env.MAGPIE_BUN) return process.env.MAGPIE_BUN;
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  const runnerRoot = path.join(configHome, "magpie", "runtimes", "bun");
  if (!fs.existsSync(runnerRoot)) return "";
  for (const version of fs.readdirSync(runnerRoot).sort().reverse()) {
    for (const name of process.platform === "win32" ? ["magpie-bun.exe", "magpie-bun"] : ["magpie-bun"]) {
      const candidate = path.join(runnerRoot, version, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "";
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => (FORBIDDEN_PORTS.has(port) ? resolve(freePort()) : resolve(port)));
    });
  });
}

function request(port, requestPath, cookie) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: requestPath,
        method: "GET",
        headers: cookie ? { Cookie: cookie } : {},
        timeout: 5000,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => {
          let json;
          try {
            json = text ? JSON.parse(text) : undefined;
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode, text, json });
        });
      },
    );
    req.once("error", reject);
    req.once("timeout", () => req.destroy(new Error("request timed out")));
    req.end();
  });
}

async function waitFor(check, timeoutMs = 30000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw lastError ?? new Error(`timed out after ${timeoutMs}ms`);
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([exited, delay(5000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([new Promise((resolve) => child.once("exit", resolve)), delay(2000)]);
  }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-invite-trae-load-"));
let magpie;
let processLog = "";

try {
  const home = path.join(tempRoot, "home");
  const configHome = path.join(tempRoot, "config");
  const cacheHome = path.join(tempRoot, "cache");
  const dataHome = path.join(tempRoot, "data");
  const runtimeDir = path.join(tempRoot, "run");
  for (const dir of [home, configHome, cacheHome, dataHome, runtimeDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(runtimeDir, 0o700);

  const [gatewayPort, webPort] = await Promise.all([freePort(), freePort()]);
  assert.notEqual(gatewayPort, webPort);
  const webKey = randomBytes(24).toString("hex");
  const bun = findBun();
  const env = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    XDG_CONFIG_HOME: configHome,
    XDG_CACHE_HOME: cacheHome,
    XDG_DATA_HOME: dataHome,
    XDG_RUNTIME_DIR: runtimeDir,
    DO_NOT_TRACK: "1",
    MAGPIE_NO_STATS: "1",
    MAGPIE_NO_KEYCHAIN: "1",
    MAGPIE_NO_SHORTCUT: "1",
    MAGPIE_UPDATE_FEED: "http://127.0.0.1:1/latest",
    MAGPIE_ADDR: `127.0.0.1:${gatewayPort}`,
    MAGPIE_WEB_KEY: webKey,
    ...(bun ? { MAGPIE_BUN: bun } : {}),
  };

  const add = spawnSync(MAGPIE, ["plugin", "add", PACKAGE_DIR], {
    env,
    cwd: tempRoot,
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(add.status, 0, `magpie plugin add failed: ${(add.stderr || add.stdout).trim()}`);

  for (const provider of ["trae-cn", "trae-global"]) {
    const use = spawnSync(MAGPIE, ["plugin", "use", PACKAGE_DIR, provider], {
      env,
      cwd: tempRoot,
      encoding: "utf8",
      timeout: 60000,
    });
    assert.equal(use.status, 0, `magpie plugin use ${provider} failed: ${(use.stderr || use.stdout).trim()}`);
  }

  const listed = spawnSync(MAGPIE, ["plugin", "list", "--json"], {
    env,
    cwd: tempRoot,
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(listed.status, 0, `magpie plugin list failed: ${(listed.stderr || listed.stdout).trim()}`);
  const listJSON = JSON.parse(listed.stdout);
  const loaded = listJSON.loaded.find((entry) => entry.spec === PACKAGE_DIR);
  assert.ok(loaded, "package is missing from magpie plugin list");
  assert.deepEqual(loaded.provides, ["trae-cn", "trae-global"]);
  assert.ok(loaded.files.includes(path.join(PACKAGE_DIR, "index.mjs")));

  magpie = spawn(MAGPIE, ["web", "--addr", `127.0.0.1:${webPort}`, "--no-open"], {
    env,
    cwd: home,
    stdio: ["ignore", "pipe", "pipe"],
  });
  magpie.stdout.on("data", (chunk) => {
    processLog += chunk;
  });
  magpie.stderr.on("data", (chunk) => {
    processLog += chunk;
  });

  const cookie = `magpie_web_${webPort}=${webKey}`;
  const pluginsPayload = await waitFor(async () => {
    const response = await request(webPort, "/api/plugins", cookie);
    if (response.status !== 200 || !response.json) return null;
    const entry = response.json.plugins?.find((plugin) => plugin.spec === PACKAGE_DIR);
    return entry?.providers?.length ? response.json : null;
  });

  const pluginsEntry = pluginsPayload.plugins.find((plugin) => plugin.spec === PACKAGE_DIR);
  assert.equal(pluginsEntry.version, EXPECTED_VERSION);
  assert.ok(pluginsEntry.providers.includes("Trae CN"));
  assert.ok(pluginsEntry.providers.includes("Trae Global"));
  assert.ok(pluginsEntry.serves.includes("Trae CN"));
  assert.ok(pluginsEntry.serves.includes("Trae Global"));

  const providersPayload = await waitFor(async () => {
    const response = await request(webPort, "/api/providers", cookie);
    if (response.status !== 200 || !response.json) return null;
    const rows = response.json.plugins ?? [];
    return ["trae-cn", "trae-global"].every((id) => rows.some((row) => row.id === id && row.spec === PACKAGE_DIR))
      ? response.json
      : null;
  });

  const cn = providersPayload.plugins.find((row) => row.id === "trae-cn");
  const global = providersPayload.plugins.find((row) => row.id === "trae-global");
  assert.equal(cn.spec, PACKAGE_DIR);
  assert.equal(global.spec, PACKAGE_DIR);
  assert.equal(cn.signedIn, false);
  assert.equal(global.signedIn, false);
  assert.ok(cn.methods.some((method) => method.type === "oauth"));
  assert.ok(cn.models > 0);

  console.log(JSON.stringify({
    magpie: spawnSync(MAGPIE, ["--version"], { env, encoding: "utf8", timeout: 15000 }).stdout.trim(),
    isolatedConfigHome: configHome,
    pluginSpec: PACKAGE_DIR,
    pluginVersion: pluginsEntry.version,
    pluginsApiProviders: pluginsEntry.providers,
    providers: [
      { id: cn.id, name: cn.name, spec: cn.spec, signedIn: cn.signedIn, models: cn.models },
      { id: global.id, name: global.name, spec: global.spec, signedIn: global.signedIn, models: global.models },
    ],
    liveConfigTouched: false,
  }, null, 2));
} catch (error) {
  if (processLog) console.error(processLog.trim());
  throw error;
} finally {
  await stop(magpie);
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
