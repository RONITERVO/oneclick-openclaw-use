const viewOrder = ["agentHome", "automator", "settings"];
const tabs = [...document.querySelectorAll("[data-view]")];
const panels = [...document.querySelectorAll("[data-view-panel]")];
const statusDot = document.getElementById("statusDot");
const localUrl = document.getElementById("localUrl");
const phoneUrl = document.getElementById("phoneUrl");
const gatewayStatus = document.getElementById("gatewayStatus");
const meshnetAddress = document.getElementById("meshnetAddress");
const gatewayLog = document.getElementById("gatewayLog");
let activeIndex = 0;

function editableTarget(target) {
  const element = target instanceof Element ? target : null;
  if (!element) return false;
  const tag = element.tagName.toLowerCase();
  return element.isContentEditable || tag === "input" || tag === "textarea" || tag === "select";
}

function setView(index) {
  activeIndex = (index + viewOrder.length) % viewOrder.length;
  const active = viewOrder[activeIndex];
  for (const tab of tabs) {
    const selected = tab.dataset.view === active;
    tab.classList.toggle("is-active", selected);
    tab.setAttribute("aria-selected", selected ? "true" : "false");
  }
  for (const panel of panels) {
    panel.classList.toggle("is-active", panel.dataset.viewPanel === active);
  }
}

function handleKeys(event) {
  if (editableTarget(event.target) || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === "ArrowRight") {
    event.preventDefault();
    setView(activeIndex + 1);
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    setView(activeIndex - 1);
  }
}

function attachFrameKeys(frame) {
  frame.addEventListener("load", () => {
    try {
      frame.contentWindow.addEventListener("keydown", handleKeys, true);
    } catch {
    }
  });
}

async function refreshHealth() {
  try {
    const response = await fetch("/api/oneclick/health", { cache: "no-store" });
    const payload = await response.json();
    const network = payload.network || {};
    const gateway = payload.gateway || {};
    localUrl.textContent = network.loopbackUrl || "Unavailable";
    phoneUrl.textContent = network.tailnetAgentHomeUrl || "No Meshnet address detected";
    meshnetAddress.textContent = network.tailnetIp || "Not detected";
    gatewayStatus.textContent = gateway.running
      ? `Running${gateway.elevated ? " elevated" : ""} on port ${gateway.port}${gateway.proxyRunning ? " with local proxy" : ""}`
      : gateway.error || "Not running";
    gatewayLog.textContent = (gateway.logs || []).join("\n");
    statusDot.classList.toggle("is-ok", Boolean(payload.ok && gateway.running));
    statusDot.classList.toggle("is-warn", Boolean(payload.ok && !gateway.running));
  } catch {
    localUrl.textContent = "Unavailable";
    phoneUrl.textContent = "Unavailable";
    gatewayStatus.textContent = "Unavailable";
    meshnetAddress.textContent = "Unavailable";
    statusDot.classList.remove("is-ok");
    statusDot.classList.add("is-warn");
  }
}

for (const tab of tabs) {
  tab.addEventListener("click", () => setView(viewOrder.indexOf(tab.dataset.view)));
}

document.addEventListener("keydown", handleKeys, true);
for (const frame of document.querySelectorAll("iframe")) attachFrameKeys(frame);
refreshHealth();
setInterval(refreshHealth, 5000);
