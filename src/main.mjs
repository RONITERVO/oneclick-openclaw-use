import { app, BrowserWindow, shell } from "electron";

import { startGateway, stopGateway } from "./gateway-manager.mjs";
import { startUnifiedServer } from "./server.mjs";

let mainWindow = null;
let serverHandle = null;
let isQuitting = false;

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 720,
    title: "OpenClaw OneClick",
    autoHideMenuBar: true,
    backgroundColor: "#0b0f14",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (/^https?:\/\//i.test(targetUrl)) {
      shell.openExternal(targetUrl);
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    if (targetUrl.startsWith(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(targetUrl)) {
      shell.openExternal(targetUrl);
    }
  });
  mainWindow.loadURL(url);
}

async function closeServer() {
  if (!serverHandle?.server) return;
  const server = serverHandle.server;
  serverHandle = null;
  await new Promise((resolveClose) => server.close(() => resolveClose()));
}

async function quitCleanly() {
  if (isQuitting) return;
  isQuitting = true;
  try {
    await closeServer();
    await stopGateway();
  } finally {
    app.exit(0);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    serverHandle = await startUnifiedServer();
    startGateway().catch(() => {});
    createWindow(serverHandle.urls.loopbackUrl);
  }).catch((error) => {
    console.error(error);
    app.exit(1);
  });

  app.on("activate", () => {
    if (!mainWindow && serverHandle?.urls?.loopbackUrl) {
      createWindow(serverHandle.urls.loopbackUrl);
    }
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("before-quit", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    quitCleanly();
  });
}
