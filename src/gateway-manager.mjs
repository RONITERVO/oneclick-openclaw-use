import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { firstTailnetIPv4 } from "./network.mjs";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
function unpackedPath(path) {
  return path.includes(".asar")
    ? path.replace(".asar", ".asar.unpacked")
    : path;
}

const proxyScriptPath = unpackedPath(resolve(rootDir, "src", "loopback-proxy.cjs"));
const stateDir = join(homedir(), ".openclaw", "oneclick");
const ownerPath = join(stateDir, "loopback-owner.txt");
const elevatedGatewayScriptPath = join(stateDir, "elevated-gateway.ps1");
const elevatedGatewayPidPath = join(stateDir, "gateway.pid");
const elevatedGatewayLogPath = join(stateDir, "gateway-elevated.log");
const gatewayPort = Number.parseInt(process.env.OPENCLAW_GATEWAY_PORT || "18789", 10);

let gatewayProcess = null;
let proxyProcess = null;
let elevatedGateway = false;
let runId = "";
let status = {
  enabled: true,
  running: false,
  proxyRunning: false,
  port: gatewayPort,
  tailnetIp: "",
  url: "",
  error: "",
  lastExit: null,
  logs: [],
};

function processIsRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function readPid(path) {
  try {
    const pid = Number.parseInt(readFileSync(path, "utf8").trim(), 10);
    return Number.isInteger(pid) ? pid : 0;
  } catch {
    return 0;
  }
}

function appendLog(line) {
  const text = String(line || "").trim();
  if (!text) return;
  status.logs = [...status.logs, ...text.split(/\r?\n/).filter(Boolean)].slice(-60);
}

function execOpenClaw(args, { timeoutMs = 12000 } = {}) {
  return new Promise((resolveExec) => {
    const command = process.platform === "win32" ? "cmd.exe" : "openclaw";
    const commandArgs = process.platform === "win32"
      ? ["/d", "/s", "/c", "openclaw", ...args]
      : args;
    execFile(command, commandArgs, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => {
      resolveExec({
        ok: !error,
        code: error?.code ?? 0,
        error: error?.message || "",
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
      });
    });
  });
}

async function openClawAvailable() {
  const result = await execOpenClaw(["--version"], { timeoutMs: 4000 });
  if (result.ok) return true;
  const output = `${result.stdout}\n${result.stderr}\n${result.error}`.trim();
  status.error = output || "openclaw command was not found on PATH.";
  appendLog(status.error);
  return false;
}

async function killProcessTree(child) {
  if (!child?.pid) return;
  if (process.platform !== "win32") {
    child.kill("SIGTERM");
    return;
  }
  await new Promise((resolveKill) => {
    execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => resolveKill());
  });
}

async function killProcessTreeByPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform !== "win32") {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
    }
    return;
  }
  await new Promise((resolveKill) => {
    execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolveKill());
  });
}

function spawnNodeScript(scriptPath, args) {
  const env = { ...process.env };
  if (process.versions?.electron) {
    env.ELECTRON_RUN_AS_NODE = "1";
  }
  return spawn(process.execPath, [scriptPath, ...args], {
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function startLoopbackProxy(tailnetIp) {
  if (proxyProcess?.pid) return;
  await mkdir(dirname(ownerPath), { recursive: true });
  await writeFile(ownerPath, runId, "ascii");
  proxyProcess = spawnNodeScript(proxyScriptPath, [
    tailnetIp,
    String(gatewayPort),
    ownerPath,
    runId,
  ]);
  status.proxyRunning = true;
  proxyProcess.stdout?.on("data", (chunk) => appendLog(chunk));
  proxyProcess.stderr?.on("data", (chunk) => appendLog(chunk));
  proxyProcess.once("exit", (code, signal) => {
    status.proxyRunning = false;
    appendLog(`loopback proxy exited code=${code ?? ""} signal=${signal ?? ""}`);
    proxyProcess = null;
  });
}

function psLiteral(value) {
  return `'${String(value || "").replace(/'/g, "''")}'`;
}

function encodedPowerShell(command) {
  return Buffer.from(command, "utf16le").toString("base64");
}

async function writeElevatedGatewayScript() {
  await mkdir(stateDir, { recursive: true });
  const script = String.raw`param(
  [Parameter(Mandatory=$true)][string] $RunId,
  [Parameter(Mandatory=$true)][string] $OwnerPath,
  [Parameter(Mandatory=$true)][string] $GatewayPidPath,
  [Parameter(Mandatory=$true)][string] $LogPath,
  [Parameter(Mandatory=$true)][int] $Port,
  [Parameter(Mandatory=$true)][string] $BindMode,
  [string] $TailnetIp = "",
  [int] $ParentPid = 0
)

$ErrorActionPreference = "Continue"
$env:PATH = "$env:APPDATA\npm;C:\Program Files\nodejs;$env:PATH"

function Write-OneClickLog {
  param([string] $Message)
  try {
    $dir = Split-Path -Parent $LogPath
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Add-Content -Path $LogPath -Value "$(Get-Date -Format o) $Message" -Encoding UTF8
  } catch {
  }
}

function Test-OwnerCurrent {
  try {
    if ($ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
      return $false
    }
    return ((Get-Content -Raw -LiteralPath $OwnerPath -ErrorAction Stop).Trim() -eq $RunId)
  } catch {
    return $false
  }
}

function Stop-GatewayProcess {
  param([int] $ProcessId)
  if ($ProcessId -le 0) { return }
  try {
    & taskkill.exe /PID $ProcessId /T /F *> $null
  } catch {
    Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
  }
}

try {
  Write-OneClickLog "elevated gateway helper starting bind=$BindMode port=$Port"
  if (-not (Get-Command openclaw -ErrorAction SilentlyContinue)) {
    Write-OneClickLog "openclaw command was not found"
    exit 2
  }
  & openclaw config set agents.defaults.thinkingDefault xhigh *> $null
  if ($TailnetIp) {
    & openclaw config set gateway.remote.url "ws://$($TailnetIp):$Port" *> $null
  }

  $gatewayCommand = @(
    '$env:PATH = "$env:APPDATA\npm;C:\Program Files\nodejs;$env:PATH"',
    "& openclaw gateway run --force --bind '$BindMode' --port $Port --compact *>> '$($LogPath.Replace("'", "''"))'"
  ) -join [Environment]::NewLine
  $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($gatewayCommand))
  $gateway = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", $encoded) -WindowStyle Hidden -PassThru
  Set-Content -LiteralPath $GatewayPidPath -Value $gateway.Id -Encoding ASCII
  Write-OneClickLog "gateway process started pid=$($gateway.Id)"

  while ($true) {
    Start-Sleep -Seconds 2
    if (-not (Test-OwnerCurrent)) {
      Write-OneClickLog "owner stopped; stopping gateway pid=$($gateway.Id)"
      Stop-GatewayProcess -ProcessId $gateway.Id
      Remove-Item -LiteralPath $GatewayPidPath -Force -ErrorAction SilentlyContinue
      exit 0
    }
    if (-not (Get-Process -Id $gateway.Id -ErrorAction SilentlyContinue)) {
      Write-OneClickLog "gateway process exited"
      Remove-Item -LiteralPath $GatewayPidPath -Force -ErrorAction SilentlyContinue
      exit 0
    }
  }
} catch {
  Write-OneClickLog "elevated gateway helper failed: $($_.Exception.Message)"
  Remove-Item -LiteralPath $GatewayPidPath -Force -ErrorAction SilentlyContinue
  exit 1
}
`;
  await writeFile(elevatedGatewayScriptPath, script, "utf8");
}

async function startElevatedGateway({ bindMode, tailnetIp }) {
  elevatedGateway = true;
  await writeElevatedGatewayScript();
  await mkdir(dirname(ownerPath), { recursive: true });
  await writeFile(ownerPath, runId, "ascii");
  await rm(elevatedGatewayPidPath, { force: true }).catch(() => {});

  const command = [
    "$argsList = @(",
    '"-NoProfile", "-ExecutionPolicy", "Bypass", "-File",',
    `${psLiteral(elevatedGatewayScriptPath)},`,
    '"-RunId",', `${psLiteral(runId)},`,
    '"-OwnerPath",', `${psLiteral(ownerPath)},`,
    '"-GatewayPidPath",', `${psLiteral(elevatedGatewayPidPath)},`,
    '"-LogPath",', `${psLiteral(elevatedGatewayLogPath)},`,
    '"-Port",', `${psLiteral(String(gatewayPort))},`,
    '"-BindMode",', `${psLiteral(bindMode)},`,
    '"-TailnetIp",', `${psLiteral(tailnetIp)},`,
    '"-ParentPid",', `${psLiteral(String(process.pid))}`,
    ");",
    'Start-Process -FilePath "powershell.exe" -Verb RunAs -WindowStyle Hidden -ArgumentList $argsList',
  ].join(" ");

  await new Promise((resolveLaunch, rejectLaunch) => {
    execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodedPowerShell(command)], {
      windowsHide: true,
      timeout: 30000,
    }, (error) => {
      if (error) rejectLaunch(error);
      else resolveLaunch();
    });
  });

  status.running = true;
  appendLog("requested elevated OpenClaw Gateway start");
}

async function startGateway() {
  if (process.env.OPENCLAW_ONECLICK_START_GATEWAY === "0") {
    status.enabled = false;
    status.error = "Gateway auto-start disabled by OPENCLAW_ONECLICK_START_GATEWAY=0.";
    return statusSnapshot();
  }
  if (gatewayProcess?.pid) return statusSnapshot();

  status.enabled = true;
  status.error = "";
  status.tailnetIp = firstTailnetIPv4();
  status.url = status.tailnetIp ? `http://${status.tailnetIp}:${gatewayPort}/` : `http://127.0.0.1:${gatewayPort}/`;
  if (!(await openClawAvailable())) return statusSnapshot();

  if (status.tailnetIp) {
    await execOpenClaw(["config", "set", "gateway.remote.url", `ws://${status.tailnetIp}:${gatewayPort}`], { timeoutMs: 8000 });
  }
  await execOpenClaw(["config", "set", "agents.defaults.thinkingDefault", "xhigh"], { timeoutMs: 8000 });

  const bindMode = status.tailnetIp ? "tailnet" : "127.0.0.1";
  const args = ["gateway", "run", "--force", "--bind", bindMode, "--port", String(gatewayPort), "--compact"];
  runId = randomUUID();

  if (process.platform === "win32" && process.env.OPENCLAW_ONECLICK_ELEVATE_GATEWAY !== "0") {
    try {
      await startElevatedGateway({ bindMode, tailnetIp: status.tailnetIp });
    } catch (error) {
      elevatedGateway = false;
      status.running = false;
      status.error = `Admin approval was cancelled or failed: ${error?.message || error}`;
      appendLog(status.error);
      return statusSnapshot();
    }
    if (status.tailnetIp) {
      setTimeout(() => {
        startLoopbackProxy(status.tailnetIp).catch((error) => {
          status.proxyRunning = false;
          appendLog(`loopback proxy failed: ${error?.message || error}`);
        });
      }, 6000).unref();
    }
    return statusSnapshot();
  }

  const command = process.platform === "win32" ? "cmd.exe" : "openclaw";
  const commandArgs = process.platform === "win32"
    ? ["/d", "/s", "/c", "openclaw", ...args]
    : args;

  gatewayProcess = spawn(command, commandArgs, {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  status.running = true;
  status.lastExit = null;
  appendLog(`starting openclaw ${args.join(" ")}`);

  gatewayProcess.stdout?.on("data", (chunk) => appendLog(chunk));
  gatewayProcess.stderr?.on("data", (chunk) => appendLog(chunk));
  gatewayProcess.once("exit", (code, signal) => {
    status.running = false;
    status.lastExit = { code, signal, at: new Date().toISOString() };
    appendLog(`gateway exited code=${code ?? ""} signal=${signal ?? ""}`);
    gatewayProcess = null;
  });

  if (status.tailnetIp) {
    setTimeout(() => {
      startLoopbackProxy(status.tailnetIp).catch((error) => {
        status.proxyRunning = false;
        appendLog(`loopback proxy failed: ${error?.message || error}`);
      });
    }, 6000).unref();
  }

  return statusSnapshot();
}

async function stopGateway() {
  const ownedRunId = runId;
  runId = "";
  try {
    if (ownedRunId) await writeFile(ownerPath, "", "ascii");
  } catch {
  }
  await killProcessTree(proxyProcess);
  await killProcessTree(gatewayProcess);
  await killProcessTreeByPid(readPid(elevatedGatewayPidPath));
  proxyProcess = null;
  gatewayProcess = null;
  elevatedGateway = false;
  status.running = false;
  status.proxyRunning = false;
  await rm(ownerPath, { force: true }).catch(() => {});
  await rm(elevatedGatewayPidPath, { force: true }).catch(() => {});
}

function statusSnapshot() {
  const elevatedPid = readPid(elevatedGatewayPidPath);
  const elevatedRunning = elevatedGateway && (elevatedPid ? processIsRunning(elevatedPid) : status.running);
  if (existsSync(elevatedGatewayLogPath)) {
    try {
      status.logs = readFileSync(elevatedGatewayLogPath, "utf8").split(/\r?\n/).filter(Boolean).slice(-60);
    } catch {
    }
  }
  return {
    ...status,
    elevated: elevatedGateway,
    running: (Boolean(gatewayProcess?.pid) && status.running) || elevatedRunning,
    proxyRunning: Boolean(proxyProcess?.pid) && status.proxyRunning,
  };
}

export {
  startGateway,
  statusSnapshot as gatewayStatus,
  stopGateway,
};
