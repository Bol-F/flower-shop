import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import next from "next";

// Exercise the compiled build for one smoke run against disposable fixtures.
const api = "http://localhost:8041";
const web = "http://localhost:3041";
assert.equal(process.env.NEXT_PUBLIC_API_URL, api, "Build and run with the local QA API origin");
assert.ok(process.env.FLOWER_QA_PASSWORD, "Set the disposable fixture password");
const app = next({ dev: false, hostname: "127.0.0.1", port: 3041 });
await app.prepare();
const server = createServer(app.getRequestHandler());
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(3041, "127.0.0.1", resolve);
  });
  const result = await promisify(execFile)(process.execPath, ["scripts/qa-smoke.mjs"], {
    env: { ...process.env, FLOWER_QA_WEB_URL: web, FLOWER_QA_API_URL: api },
    timeout: 120_000,
  });
  process.stdout.write(result.stdout);
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  throw error;
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await app.close();
}
