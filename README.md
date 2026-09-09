# OpenClaw OneClick

> **Legacy project — retired on 9 September 2026.**
>
> This repository is retained for reference. OpenClaw's official Windows Hub,
> Android app, and Automations workspace now cover much of OneClick's original
> purpose. For new installations, use the [official OpenClaw installation guide](https://docs.openclaw.ai/install).
>
> This version is not maintained or verified against current OpenClaw releases.
> Its session and transcript readers use legacy JSON/JSONL files; current
> OpenClaw uses SQLite. The instructions below describe the historical release.

OpenClaw OneClick is the v1.0 Windows app that combines Agent Home and OpenClaw Automator behind one local dashboard server.

The user flow is intentionally simple:

1. Start **OpenClaw OneClick**.
2. The app opens Agent Home.
3. Use Left/Right arrow keys or the top tabs to switch between Agent Home, Automator, and Settings.
4. Closing the app closes the dashboard server and any Gateway process started by this app.

## What Runs

- One dashboard server on `http://127.0.0.1:18888/`.
- Agent Home at `http://127.0.0.1:18888/agent-home/`.
- Automator at `http://127.0.0.1:18888/automator/`.
- Automator APIs and workflow tool routes on the same server.
- Best-effort OpenClaw Gateway process on port `18789` when `openclaw` is available.

On Windows, OneClick keeps the UI/dashboard server non-admin but requests UAC elevation for the OpenClaw Gateway process by default. That gives OpenClaw the elevated runtime it prefers without running the local web UI as administrator.

The dashboard server listens on private network interfaces so a phone on Meshnet/Tailnet can open Agent Home. Remote clients are restricted to Agent Home routes in this release. Automator and command-running APIs remain loopback-only.

## Phone Agent Home

Keep the private overlay network active on both devices. In the Android tunnel app, use the PC Meshnet/Tailnet host and dashboard port:

```text
18888
```

Open:

```text
http://127.0.0.1:18888/agent-home/
```

The Windows app Settings page also shows the detected Meshnet Agent Home URL when a `100.64.0.0/10` address is available.

## Developer Commands

Install dependencies:

```powershell
npm install
```

Run the Windows app:

```powershell
npm start
```

Run only the server for backend verification:

```powershell
npm run server
```

Run tests:

```powershell
npm test
```

Build the one-click Windows installer:

```powershell
npm run dist
```

The installer is written to `dist/`.

Build the Android tunnel APK:

```powershell
.\scripts\Build-OpenClawTunnel.ps1
```

For production Android distribution, pass a real release keystore:

```powershell
.\scripts\Build-OpenClawTunnel.ps1 -KeystorePath C:\path\release.jks -KeyAlias openclaw -StorePass <store-pass> -KeyPass <key-pass>
```

## Runtime State

OneClick-specific Automator state is stored under:

```text
%USERPROFILE%\.openclaw\oneclick\automator
```

Loopback proxy state is stored under:

```text
%USERPROFILE%\.openclaw\oneclick
```

The OpenClaw Gateway child process still uses OpenClaw's normal user configuration.

## Environment Overrides

- `OPENCLAW_ONECLICK_PORT`: dashboard port, default `18888`.
- `OPENCLAW_ONECLICK_HOST`: dashboard bind host, default `0.0.0.0`.
- `OPENCLAW_ONECLICK_START_GATEWAY=0`: skip Gateway auto-start.
- `OPENCLAW_ONECLICK_ELEVATE_GATEWAY=0`: start Gateway without UAC elevation.
- `OPENCLAW_MESH_IP`: force the Meshnet/Tailnet IPv4 address.
- `OPENCLAW_GATEWAY_PORT`: Gateway port, default `18789`.
