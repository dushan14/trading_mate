import { defineConfig, type Plugin } from "vite";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const root = import.meta.dirname;
const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");

/**
 * The Sync button's back end, for `pnpm dev` only (there is no other server),
 * plus /data/* served live from public/data so synced days need no restart.
 * Runs scripts/sync.ts and passes its JSON lines straight to the browser:
 *   GET  /api/sync/status                    → one status object
 *   POST /api/sync/run?mode=new[&start=D]    → a stream of progress lines
 *   POST /api/sync/run?mode=older&date=D
 * Closing the request stops the sync after the days in flight; what finished is kept.
 */
function syncApi(): Plugin {
  let running: ChildProcess | null = null;
  const run = (args: string[]) => spawn(process.execPath, [tsxCli, path.join(root, "scripts/sync.ts"), ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });

  return {
    name: "trading-mate-sync",
    configureServer(server) {
      // Vite lists public/ once at startup and only updates that list through
      // its file watcher, which ignores public/data (see below). So days a sync
      // writes would 404 until a restart. Serve /data/* straight from disk.
      const dataDir = path.join(root, "public/data");
      server.middlewares.use("/data", (req, res, next) => {
        const rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
        const file = path.join(dataDir, rel);
        if (!file.startsWith(dataDir + path.sep) || !file.endsWith(".json")) return next();
        fs.readFile(file, (err, body) => {
          if (err) {
            res.statusCode = 404;
            res.end();
            return;
          }
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-cache");
          res.end(body);
        });
      });

      server.middlewares.use("/api/sync", (req, res) => {
        const url = new URL(req.url ?? "/", "http://x");
        res.setHeader("Cache-Control", "no-store");

        if (req.method === "GET" && url.pathname === "/status") {
          const child = run(["--status"]);
          let out = "";
          let err = "";
          child.stdout!.on("data", (b) => (out += b));
          child.stderr!.on("data", (b) => (err += b));
          child.on("close", () => {
            const line = out.trim().split("\n").pop() || JSON.stringify({ type: "error", text: err.trim() || "Status failed" });
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ...JSON.parse(line), running: !!running }));
          });
          return;
        }

        if (req.method === "POST" && url.pathname === "/run") {
          if (running) {
            res.statusCode = 409;
            res.end(JSON.stringify({ type: "error", text: "A sync is already running." }));
            return;
          }
          const mode = url.searchParams.get("mode");
          const date = url.searchParams.get("date") ?? "";
          const start = url.searchParams.get("start") ?? "";
          const args = mode === "older" ? ["--older", date] : start ? ["--start", start] : [];
          const child = (running = run(args));
          res.setHeader("Content-Type", "application/x-ndjson");
          child.stdout!.on("data", (b) => res.writable && res.write(b));
          let err = "";
          child.stderr!.on("data", (b) => (err += b));
          child.on("close", (code) => {
            running = null;
            if (code && err.trim() && res.writable) res.write(JSON.stringify({ type: "error", text: err.trim().split("\n").slice(-3).join("\n") }) + "\n");
            res.end();
          });
          // The browser cancelled (or went away): finish the days in flight, then stop.
          res.on("close", () => {
            if (child.exitCode === null) child.kill("SIGTERM");
          });
          return;
        }

        res.statusCode = 404;
        res.end();
      });
    },
  };
}

export default defineConfig({
  plugins: [syncApi()],
  server: {
    // Sync rewrites data/ and public/data; that isn't a code change.
    watch: { ignored: ["**/data/**", "**/public/data/**", "**/output/**"] },
  },
});
