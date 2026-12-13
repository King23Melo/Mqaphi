# Windows setup and operating runbook

## Prerequisites
- Windows 10/11, VS Code, Git, Node.js 22 or later, npm 10 or later.
- The Bridge repository cloned to a local folder.
- The official OpenAI tunnel-client installed and available on PATH (or its full executable path).
- A Secure MCP Tunnel ID and runtime key created with the required Platform permissions.
- A separate folder for the project workspace to expose.

## Install and build
Run in PowerShell from the Bridge repository root:

```powershell
npm install
npm run validate
npm run build --workspace=the-bridge-vscode
```

## Configure VS Code
1. Open the Bridge repository in VS Code.
2. Build and launch the extension only after the required review/approval.
3. Run **The Bridge: Set Installation Path** and select the Bridge repository root.
4. Open the project folder that ChatGPT may inspect.
5. Run **The Bridge: Configure Secure MCP Tunnel**.
6. Enter the tunnel ID and runtime key in the local VS Code prompts. The key is stored in VS Code SecretStorage, not settings or source control.
7. Run **The Bridge: Start Secure MCP Tunnel (Read Only)**.

The extension sets BRIDGE_WORKSPACE_ROOT to the currently opened project and uses the official tunnel-client profile flow:
- init with sample_mcp_stdio_local
- doctor --profile bridge-local --explain
- run --profile bridge-local

The tunnel-client launches the MCP server as a stdio child process. Do not start a second standalone server process.

## ChatGPT connection
1. In ChatGPT on the web, open Plugins and choose Add custom MCP server.
2. Select Connection: Tunnel and choose/paste the same tunnel ID.
3. Confirm the app is being created in the intended ChatGPT workspace.
4. Configure the connection and approval settings; always require approval for the workspace_replace_file tool.
5. Make a safe bridge_ping call, followed by a harmless workspace listing/read.
6. Confirm a path traversal attempt is denied.
7. Keep the Windows host and tunnel-client running while using the ChatGPT app.

The intended account/workspace must support custom MCP apps and the required tunnel permissions. A Go subscription alone is not proof of eligibility; verify the actual account before treating Stage 0 as complete.

## Write access
Read-only mode is the default. If file edits are required, run **The Bridge: Start Secure MCP Tunnel (Enable Writes)** and confirm the local warning. ChatGPT must still ask for approval on every file replacement. Writes require the current file SHA-256, reject protected paths, create a local backup, and append a metadata-only audit record. No delete, arbitrary shell or Git push/merge tool exists.

## Recovery
- Run **The Bridge: Stop Secure MCP Tunnel**.
- Check the The Bridge output channel and tunnel-client doctor output.
- Reconfigure or restart the tunnel-client if necessary.
- Revoke the runtime key in Platform settings if it is suspected compromised.
