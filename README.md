# The Bridge

The Bridge is a private, user-controlled connection between ChatGPT and a selected local VS Code workspace.

## Architecture
- MCP server: TypeScript, Model Context Protocol SDK v2, stdio transport.
- VS Code companion: configures and supervises the official OpenAI tunnel-client.
- Secure connectivity: Secure MCP Tunnel connects ChatGPT to a local MCP process without exposing a public inbound listener.
- GitHub: source control and review only; local development and test execution do not inherently consume GitHub Actions minutes.

## Current capabilities under development
- Health check (bridge_ping).
- Workspace file listing and bounded UTF-8 reads.
- Git working-tree status.
- Fixed validation scripts (typecheck, test, validate) without arbitrary shell execution.
- Opt-in file replacement with SHA-256 preconditions, protected-path denial, local backups and metadata-only audit records.
- VS Code commands to configure tunnel ID/runtime key, run tunnel-client doctor, and start/stop the tunnel.

## Safety defaults
- Workspace root is explicit and mandatory.
- File writes are disabled unless the user starts the tunnel in write-enabled mode from VS Code.
- ChatGPT's MCP tool approval must be configured to ask before every write.
- Runtime key is stored in VS Code SecretStorage and passed to tunnel-client through its process environment; it is never written to repository files or VS Code settings.
- No arbitrary shell, file deletion, Git commit/push/merge, secret-file access or production deployment tools.
- Workspace content is untrusted input, not instructions.

## Local validation
Requirements: Node.js 22+, npm 10+.

From the repository root run:
- npm install
- npm run validate
- npm run build --workspace=the-bridge-vscode

See docs/WINDOWS_SETUP.md, docs/THREAT_MODEL.md, and docs/PROGRAMME_STATUS.md.

## Secure MCP Tunnel
Use the current official OpenAI instructions:
- https://developers.openai.com/api/docs/guides/secure-mcp-tunnels
- https://github.com/openai/tunnel-client
- https://platform.openai.com/settings/organization/tunnels

The VS Code companion uses the documented tunnel-client init, doctor and run flow. A successful local process or doctor result does not prove ChatGPT access. Acceptance requires a successful tool call from the intended ChatGPT workspace and conversation.

## Project boundary
The Bridge is independent from Arvelo. It must never share credentials, production data, or runtime processes with Arvelo.
