import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { handleAgentHomeRequest } from "../agent-home/src/server.mjs";
import {
  handleAutomatorRequest,
  initializeAutomatorRuntime,
  shutdownAutomatorRuntime,
} from "../automator/lib/app.mjs";
import { gatewayStatus } from "./gateway-manager.mjs";
import {
  isLoopbackAddress,
  isPrivateNetworkAddress,
  isTailnetAddress,
  localNetworkSummary,
  normalizeIp,
} from "./network.mjs";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const shellDir = resolve(rootDir, "public", "shell");
const defaultPort = 18888;
const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml; charset=utf-8"],
  [".png", "image/png"],
  [".ico", "image/x-icon"],
]);

let initialized = false;

function parsePort(value, fallback = defaultPort) {
  const port = Number.parseInt(String(value || ""), 10);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : fallback;
}

function jsonResponse(res, status, payload) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload, null, 2));
}

function textResponse(res, status, body) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(String(body ?? ""));
}

function redirect(res, location) {
  res.writeHead(302, {
    "location": location,
    "cache-control": "no-store",
  });
  res.end();
}

async function serveStaticFile(req, res, baseDir, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    jsonResponse(res, 405, { ok: false, error: "Method not allowed." });
    return;
  }
  const requested = pathname === "/" ? "/index.html" : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(requested);
  } catch {
    jsonResponse(res, 400, { ok: false, error: "Malformed URL path." });
    return;
  }
  const target = resolve(baseDir, `.${decoded}`);
  const rel = relative(baseDir, target);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
    jsonResponse(res, 403, { ok: false, error: "Forbidden." });
    return;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error("not a file");
    res.writeHead(200, {
      "content-type": contentTypes.get(extname(target)) || "application/octet-stream",
      "cache-control": "no-store",
      "content-length": String(info.size),
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(await readFile(target));
  } catch {
    jsonResponse(res, 404, { ok: false, error: "File not found." });
  }
}

async function withRequestUrl(req, nextUrl, handler) {
  const originalUrl = req.url;
  req.url = nextUrl;
  try {
    await handler(req);
  } finally {
    req.url = originalUrl;
  }
}

function routeWithPrefix(url, prefix) {
  const suffix = url.pathname.slice(prefix.length) || "/";
  return `${suffix}${url.search || ""}`;
}

function remotePolicy(req, pathname) {
  const remoteAddress = normalizeIp(req.socket.remoteAddress || "");
  const loopback = isLoopbackAddress(remoteAddress);
  const privateNetwork = isPrivateNetworkAddress(remoteAddress);
  const tailnet = isTailnetAddress(remoteAddress);
  if (!privateNetwork) {
    return {
      ok: false,
      loopback,
      tailnet,
      remoteAddress,
      reason: "Only loopback and private-network clients are accepted.",
    };
  }
  if (loopback) {
    return { ok: true, loopback, tailnet, remoteAddress };
  }
  const agentHomePath = pathname === "/" || pathname === "/agent-home" || pathname.startsWith("/agent-home/");
  if (!agentHomePath) {
    const automatorPath = pathname === "/automator"
      || pathname.startsWith("/automator/")
      || pathname.startsWith("/api/")
      || pathname.startsWith("/agent-tools/")
      || pathname.startsWith("/workflows/");
    if (tailnet && automatorPath) {
      return { ok: true, loopback, tailnet, remoteAddress };
    }
    return {
      ok: false,
      loopback,
      tailnet,
      remoteAddress,
      reason: "Remote clients can only open Agent Home. Automator requires Meshnet/Tailnet.",
    };
  }
  return { ok: true, loopback, tailnet, remoteAddress };
}

function healthPayload(port) {
  return {
    ok: true,
    app: "OpenClaw OneClick",
    version: "1.0.0",
    port,
    network: localNetworkSummary(port),
    gateway: gatewayStatus(),
  };
}

function createUnifiedRequestHandler({ port }) {
  return async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      const policy = remotePolicy(req, url.pathname);
      if (!policy.ok) {
        if (url.pathname === "/" && policy.remoteAddress && isPrivateNetworkAddress(policy.remoteAddress)) {
          redirect(res, "/agent-home/");
          return;
        }
        jsonResponse(res, 403, { ok: false, error: policy.reason });
        return;
      }

      if (!policy.loopback && url.pathname === "/") {
        redirect(res, "/agent-home/");
        return;
      }

      if (url.pathname === "/health" || url.pathname === "/api/oneclick/health") {
        jsonResponse(res, 200, healthPayload(port));
        return;
      }

      if (url.pathname === "/agent-home") {
        redirect(res, "/agent-home/");
        return;
      }
      if (url.pathname.startsWith("/agent-home/")) {
        await withRequestUrl(req, routeWithPrefix(url, "/agent-home"), (nextReq) => handleAgentHomeRequest(nextReq, res));
        return;
      }

      if (!policy.loopback && !policy.tailnet) {
        jsonResponse(res, 403, { ok: false, error: "Remote clients can only open Agent Home. Automator requires Meshnet/Tailnet." });
        return;
      }

      if (url.pathname === "/automator") {
        redirect(res, "/automator/");
        return;
      }
      if (url.pathname.startsWith("/automator/")) {
        await withRequestUrl(req, routeWithPrefix(url, "/automator"), (nextReq) => handleAutomatorRequest(nextReq, res));
        return;
      }

      if (url.pathname.startsWith("/api/")
        || url.pathname.startsWith("/agent-tools/")
        || url.pathname.startsWith("/workflows/")) {
        await handleAutomatorRequest(req, res);
        return;
      }

      await serveStaticFile(req, res, shellDir, url.pathname);
    } catch (error) {
      textResponse(res, 500, error?.stack || error?.message || "Unexpected server error.");
    }
  };
}

async function initializeUnifiedRuntime() {
  if (initialized) return;
  await initializeAutomatorRuntime();
  initialized = true;
}

async function shutdownUnifiedRuntime() {
  if (!initialized) return;
  initialized = false;
  shutdownAutomatorRuntime();
}

async function startUnifiedServer({
  port = parsePort(process.env.OPENCLAW_ONECLICK_PORT),
  host = process.env.OPENCLAW_ONECLICK_HOST || "0.0.0.0",
} = {}) {
  await initializeUnifiedRuntime();
  const server = createServer(createUnifiedRequestHandler({ port }));
  server.on("close", () => {
    shutdownUnifiedRuntime().catch(() => {});
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  return { server, port, host, urls: localNetworkSummary(port) };
}

export {
  createUnifiedRequestHandler,
  healthPayload,
  parsePort,
  remotePolicy,
  shutdownUnifiedRuntime,
  startUnifiedServer,
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { port, host, urls } = await startUnifiedServer();
  console.log(`OpenClaw OneClick listening on ${host}:${port}`);
  console.log(`Local: ${urls.loopbackUrl}`);
  if (urls.tailnetAgentHomeUrl) console.log(`Phone Agent Home: ${urls.tailnetAgentHomeUrl}`);
}
