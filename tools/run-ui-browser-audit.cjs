// Run the production fixture audit with server and browser in the same network context.
// Install the browser-only dependencies as documented in check-ui-browser.cjs.
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const path = require("node:path");

(async () => {
  const port = process.env.UI_AUDIT_PORT || "5173";
  const base = "http://127.0.0.1:" + port;
  const server = spawn(path.resolve(__dirname, "../node_modules/.bin/wrangler"),
    ["dev", "--local", "--ip", "127.0.0.1", "--port", port], {
      cwd: path.resolve(__dirname, "../apps/ui"), stdio: "inherit", env: process.env,
    });
  let checker;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (server.exitCode !== null) throw new Error(`Audit server exited ${server.exitCode}`);
      try {
        const response = await fetch(base + "/legal/privacy", { signal: AbortSignal.timeout(2000) });
        await response.arrayBuffer();
        if (response.ok) { ready = true; break; }
      } catch { /* Server is still loading the SSR build. */ }
      await delay(500);
    }
    if (!ready) throw new Error("Production audit server did not become ready");
    checker = spawn(process.execPath, [path.join(__dirname, "check-ui-browser.cjs")], {
      stdio: "inherit",
      env: { ...process.env, UI_AUDIT_URL: base },
    });
    process.exitCode = await new Promise((resolve, reject) => {
      checker.once("error", reject);
      checker.once("exit", (code) => resolve(code ?? 1));
    });
  } finally {
    checker?.kill();
    server.kill();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
