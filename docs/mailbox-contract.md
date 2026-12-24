# Mqaphi mailbox contract

## Workspace backup restoration (0.9.0)

The only supported restore request is `workspace.restore` with a Mqaphi-generated `backupId`:

```json
{
  "schemaVersion": 1,
  "taskId": "restore-example-001",
  "operation": "workspace.restore",
  "args": {
    "backupId": "00000000-0000-4000-8000-000000000000"
  }
}
```

The agent resolves the ID only within Mqaphi-managed backup storage. Task payloads cannot supply a filesystem path. A restore is rejected if the ID is malformed or unknown, the record is expired, the backup belongs to another canonical workspace, the target path violates workspace path policy, or the backup bytes fail SHA-256 verification.

Before restoration, the local VS Code approval modal identifies the target relative path, backup ID, recorded hash, and that the current file will be preserved as a new safety backup. Denial or timeout makes no target-file change. Restoration uses an atomic replacement and verifies the resulting SHA-256. The response includes the restored path, backup ID, pre-restore hash, restored hash, and safety-backup ID. Audit records contain metadata only.

Backups are valid for 30 days. The on-disk `TheBridge` backup directory name is retained for upgrade compatibility. Expired backups are rejected; this release does not automatically delete expired backup files. Legacy backup files without a workspace-bound metadata record are not eligible for restoration.
