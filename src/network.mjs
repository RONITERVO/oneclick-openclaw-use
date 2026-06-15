import { networkInterfaces } from "node:os";

function normalizeIp(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (raw === "::1") return "127.0.0.1";
  if (raw.startsWith("::ffff:")) return raw.slice(7);
  return raw;
}

function ipv4Octets(value) {
  const parts = normalizeIp(value).split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number(part));
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return octets;
}

function isLoopbackAddress(value) {
  const ip = normalizeIp(value);
  if (ip === "localhost") return true;
  const octets = ipv4Octets(ip);
  return Boolean(octets && octets[0] === 127);
}

function isPrivateNetworkAddress(value) {
  const ip = normalizeIp(value);
  if (isLoopbackAddress(ip)) return true;
  const octets = ipv4Octets(ip);
  if (octets) {
    const [a, b] = octets;
    return a === 10
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254);
  }
  const lower = ip.toLowerCase();
  return lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:");
}

function isTailnetAddress(value) {
  const octets = ipv4Octets(value);
  return Boolean(octets && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127);
}

function firstTailnetIPv4() {
  const configured = process.env.OPENCLAW_MESH_IP || process.env.OPENCLAW_TAILNET_IP || "";
  if (isTailnetAddress(configured)) return normalizeIp(configured);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal && isTailnetAddress(entry.address)) {
        return entry.address;
      }
    }
  }
  return "";
}

function localNetworkSummary(port) {
  const tailnetIp = firstTailnetIPv4();
  return {
    loopbackUrl: `http://127.0.0.1:${port}/`,
    agentHomeUrl: `http://127.0.0.1:${port}/agent-home/`,
    tailnetIp,
    tailnetAgentHomeUrl: tailnetIp ? `http://${tailnetIp}:${port}/agent-home/` : "",
  };
}

export {
  firstTailnetIPv4,
  isLoopbackAddress,
  isPrivateNetworkAddress,
  isTailnetAddress,
  localNetworkSummary,
  normalizeIp,
};
