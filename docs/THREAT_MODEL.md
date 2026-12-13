# The Bridge threat model

## Security objectives
- Keep the MCP server and workspace private; use an outbound Secure MCP Tunnel.
- Restrict file access to one explicitly configured workspace root.
- Treat repository files, terminal output, issue text, and model-provided arguments as untrusted data.
- Do not expose arbitrary shell execution, unrestricted file writes, secrets, or production workspaces by default.
- Keep approval boundaries outside model-controlled content.

## Trust boundaries
1. ChatGPT conversation and MCP tool invocation.
2. OpenAI-hosted Secure MCP Tunnel control plane and tunnel service.
3. User-controlled Windows host running tunnel-client and the MCP server.
4. Selected workspace directory and its contents.
5. GitHub API, authenticated separately with least-privilege repository permissions.

## Initial tool policy
- Read-only workspace listing and bounded UTF-8 file reads.
- Git status only; no push, commit, checkout, reset, or merge tool.
- Validation commands are a fixed allowlist (typecheck, test, validate), invoked without a shell.
- No arbitrary command arguments or executable paths.
- No file write/apply tool in the initial server.
- No environment-variable listing, secret-file reads, or access outside the selected workspace.
- Output is size-limited and binary files are rejected.

## Required security tests
- Absolute path, traversal, symlink escape, invalid path, oversized file, binary file.
- Command allowlist bypass and shell metacharacters.
- Malicious workspace content attempting to change tool policy.
- Secret redaction and log review.
- Process timeout, cancellation, restart and tunnel disconnect.

## Known residual risks
- A local user or malware running as the same Windows account can alter the workspace and process.
- Workspace content can contain prompt injection; the model must treat it as data.
- Tunnel runtime credentials are privileged secrets and must be entered locally, never committed or pasted into chat.
- The initial implementation is read-only; any future write capability requires a separate design, approval UX, audit record, and security review.

## Fail-safe behaviour
- Missing workspace root: server does not start.
- Invalid path or policy violation: tool call fails closed.
- Child process timeout or crash: return an error and do not retry destructive operations.
- Tunnel unavailable: no fallback public listener is started.
