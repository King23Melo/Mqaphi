# The Bridge

The Bridge is a private, user-controlled connection between ChatGPT and a selected local VS Code workspace.

## Architecture
- MCP server: TypeScript, Model Context Protocol SDK v2, stdio transport.
- VS Code companion: starts and stops the local server for the currently opened workspace.
- Secure connectivity: OpenAI Secure MCP Tunnel (tunnel-client) is the preferred ChatGPT route. The local MCP server is not exposed to the public internet.
- GitHub: source control and review only; ordinary local development and validation do not require GitHub Actions.

## Current capabilities under development
- Health check (bridge_ping).
- Workspace file listing and bounded UTF-8 reads.
- Git working-tree status.
- Fixed validation scripts (typecheck, test, validate) without arbitrary shell execution.
- Opt-in file replacement with SHA-256 preconditions, protected-path denial, local backups and metadata-only audit records.

## Safety defaults
- Workspace root is explicit and mandatory.
- File writes are disabled unless the user starts the server in write-enabled mode from VS Code.
- ChatGPT's MCP tool approval must be configured to ask before every write.
- No arbitrary shell, file deletion, Git commit/push/merge, secret-file access or production deployment tools.
- Workspace content is untrusted input, not instructions.

## Local validation
Requirements: Node.js 22+, npm 10+.

Run npm install, npm run validate, and npm run build --workspace=the-bridge-vscode from the repository root.

See docs/WINDOWS_SETUP.md, docs/THREAT_MODEL.md, and docs/PROGRAMME_STATUS.md.

## Secure MCP Tunnel
Follow the current official instructions rather than hard-coding a tunnel-client release or guessing CLI flags:
- https://developers.openai.com/api/docs/guides/secure-mcp-tunnels
- https://github.com/openai/tunnel-client
- https://platform.openai.com/settings/organization/tunnels

A successful local MCP process or tunnel readiness check does not prove ChatGPT access. Acceptance requires a successful tool call from the intended ChatGPT workspace and conversation.

## Project boundary
The Bridge is independent from Arvelo. It must never share credentials, production data, or runtime processes with Arvelo.
