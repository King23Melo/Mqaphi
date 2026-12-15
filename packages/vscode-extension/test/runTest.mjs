import { runTests } from "@vscode/test-electron";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(here, "../../..");
const extensionDevelopmentPath = path.join(repositoryRoot, "packages", "vscode-extension");
const extensionTestsPath = path.join(extensionDevelopmentPath, "test", "extension-host.js");
const workspace = await mkdtemp(path.join(os.tmpdir(), "mqaphi-vscode-extension-host-"));

try {
  await runTests({
    version: "1.95.0",
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs: [
      workspace,
      "--disable-extensions",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-gpu"
    ]
  });
} finally {
  await rm(workspace, { recursive: true, force: true });
}
