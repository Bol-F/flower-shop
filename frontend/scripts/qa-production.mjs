import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import next from "next";

// Exercise the compiled build for one smoke run against disposable fixtures.
const api = "http://localhost:8041";
const web = "http://localhost:3041";
assert.equal(process.env.NEXT_PUBLIC_API_URL, api, "Build and run with the local QA API origin");
assert.ok(process.env.FLOWER_QA_PASSWORD, "Set the disposable fixture password");
const app = next({ dev: false, hostname: "127.0.0.1", port: 3041 });
const server = createServer();
try {
  await app.prepare();
  server.on("request", app.getRequestHandler());
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(3041, "127.0.0.1", resolve);
  });
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/qa-smoke.mjs"], {
      env: { ...process.env, FLOWER_QA_WEB_URL: web, FLOWER_QA_API_URL: api },
      stdio: "inherit",
      timeout: 180_000,
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Browser smoke test stopped with ${signal ?? `exit code ${code}`}`));
    });
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (server.listening) {
    // The close callback can be dropped once Next's sockets are gone, which
    // would leave this await unsettled and end the run with exit code 13.
    let timer;
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await Promise.race([closed, new Promise((resolve) => (timer = setTimeout(resolve, 5_000)))]);
    clearTimeout(timer);
  }
  await app.close();
}
