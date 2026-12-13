# The Bridge — VS Code companion

Private development extension for The Bridge.

## Commands
- Set Installation Path
- Configure Secure MCP Tunnel
- Start Secure MCP Tunnel (Read Only)
- Start Secure MCP Tunnel (Enable Writes)
- Stop Secure MCP Tunnel
- Show Status

The extension stores the runtime key in VS Code SecretStorage. It invokes the official tunnel-client using the documented init, doctor and run commands. It launches the MCP server as the tunnel-client stdio child; do not start a separate server process.

The write-enabled command requires a local modal confirmation. Configure the ChatGPT MCP app to ask for approval on every workspace_replace_file call as a second, independent gate.

This package is a private user build, not a Marketplace publication.
