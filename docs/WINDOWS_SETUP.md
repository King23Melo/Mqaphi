# Windows setup and operating runbook

## Prerequisites
- Windows 10/11, VS Code, Git, Node.js 22 or later, npm 10 or later.
- The Bridge repository cloned to a local folder.
- A separate folder for the project workspace to expose.

## Install and build
Run in PowerShell from the repository root:

```powershell
npm install
npm run validate
npm run build --workspace=the-bridge-vscode
```

## Configure VS Code
1. Open the Bridge repository in VS Code.
2. Press F5 only after the extension has been built, or package/install a VSIX after release approval.
3. Run **The Bridge: Set Installation Path** and select the repository root.
4. Open the project folder that ChatGPT may inspect.
5. Run **The Bridge: Start Local MCP Server**.

The initial extension/server implementation is read-only. It exposes bounded file reads, workspace listing, Git status, and a fixed validation-script allowlist.

## Secure MCP Tunnel
Use only the official OpenAI tunnel-client release and current OpenAI documentation:
- https://developers.openai.com/api/docs/guides/secure-mcp-tunnels
- https://github.com/openai/tunnel-client
- https://platform.openai.com/settings/organization/tunnels

Create or select a tunnel in the intended Platform organisation and ChatGPT workspace. The person configuring the tunnel needs the documented Tunnels permissions. Enter CONTROL_PLANE_API_KEY locally in the PowerShell session or the supported credential store; never commit it, put it in a repository file, or paste it into ChatGPT.

The tunnel profile must launch the local MCP server with BRIDGE_WORKSPACE_ROOT set to the chosen project directory. Follow the current `tunnel-client help quickstart`, `init`, `doctor`, and `run` commands. Do not guess CLI flags or pin an old binary download URL.

## Verification
1. Run tunnel-client doctor with explanation.
2. Start the tunnel-client and verify healthy/ready state.
3. Add the custom MCP server in ChatGPT Plugins using Connection: Tunnel.
4. Confirm the server is associated with the intended ChatGPT workspace.
5. Call bridge_ping, workspace_list_files, and workspace_read_file on a harmless test file.
6. Confirm a denied path traversal request fails.
7. Keep the Windows host and tunnel-client running during ChatGPT tool use.

## Recovery
- Stop the VS Code server command and tunnel-client.
- Check the The Bridge output channel and tunnel-client doctor output.
- Restart the server, then the tunnel-client.
- Revoke the runtime key in Platform settings if it is suspected compromised.
