import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { createUnifiedRequestHandler, remotePolicy } from "../src/server.mjs";

async function withServer(fn) {
  const server = createServer(createUnifiedRequestHandler({ port: 18888 }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function get(baseUrl, path) {
  const response = await fetch(`${baseUrl}${path}`, { redirect: "manual" });
  return {
    status: response.status,
    location: response.headers.get("location"),
    type: response.headers.get("content-type") || "",
    text: await response.text(),
  };
}

test("serves shell, Agent Home, and Automator from one server", async () => {
  await withServer(async (baseUrl) => {
    const shell = await get(baseUrl, "/");
    assert.equal(shell.status, 200);
    assert.match(shell.text, /OpenClaw OneClick/);

    const agentHome = await get(baseUrl, "/agent-home/");
    assert.equal(agentHome.status, 200);
    assert.match(agentHome.text, /Agent Home|app\.js/);

    const automator = await get(baseUrl, "/automator/");
    assert.equal(automator.status, 200);
    assert.match(automator.text, /OpenClaw Automator|app\.js/);
  });
});

test("exposes OneClick and Automator health endpoints on the unified server", async () => {
  await withServer(async (baseUrl) => {
    const oneClick = await get(baseUrl, "/api/oneclick/health");
    assert.equal(oneClick.status, 200);
    assert.match(oneClick.type, /application\/json/);
    assert.equal(JSON.parse(oneClick.text).app, "OpenClaw OneClick");

    const automator = await get(baseUrl, "/api/health");
    assert.equal(automator.status, 200);
    assert.equal(JSON.parse(automator.text).app, "OpenClaw Automator");
  });
});

test("redirects extensionless page roots to stable trailing-slash routes", async () => {
  await withServer(async (baseUrl) => {
    const agentHome = await get(baseUrl, "/agent-home");
    assert.equal(agentHome.status, 302);
    assert.equal(agentHome.location, "/agent-home/");

    const automator = await get(baseUrl, "/automator");
    assert.equal(automator.status, 302);
    assert.equal(automator.location, "/automator/");
  });
});

test("allows mobile Meshnet clients to open Automator while ordinary LAN clients stay Agent Home only", () => {
  const requestFrom = (remoteAddress) => ({ socket: { remoteAddress } });

  assert.equal(remotePolicy(requestFrom("192.168.1.25"), "/agent-home/").ok, true);
  assert.equal(remotePolicy(requestFrom("192.168.1.25"), "/automator/").ok, false);
  assert.equal(remotePolicy(requestFrom("192.168.1.25"), "/api/health").ok, false);

  assert.equal(remotePolicy(requestFrom("100.90.85.136"), "/agent-home/").ok, true);
  assert.equal(remotePolicy(requestFrom("100.90.85.136"), "/automator/").ok, true);
  assert.equal(remotePolicy(requestFrom("100.90.85.136"), "/api/health").ok, true);

  assert.equal(remotePolicy(requestFrom("8.8.8.8"), "/agent-home/").ok, false);
});
