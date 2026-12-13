# The Bridge VS Code companion

The extension provides explicit start/stop/status commands for the local MCP server.

## Setup

1. Install dependencies in the repository root with `npm install`.
2. Build the extension with `npm run build --workspace=the-bridge-vscode`.
3. Install the generated VSIX only after the programme's Stage 6 security review and Stage 7 acceptance.
4. In VS Code, run **The Bridge: Set Installation Path** and select the repository folder.
5. Open the project workspace you want to expose.
6. Run **The Bridge: Start Local MCP Server**.

The MCP server only exposes the selected workspace through its configured root. ChatGPT connectivity is a separate Secure MCP Tunnel process and must be configured with a locally entered runtime key. The extension never stores tunnel credentials.

## Commands

- `The Bridge: Set Installation Path`
- `The Bridge: Start Local MCP Server`
- `The Bridge: Stop Local MCP Server`
- `The Bridge: Show Status`

The extension does not expose arbitrary terminal execution, file writes, or Git pushes.
