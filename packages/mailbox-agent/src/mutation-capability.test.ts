import test from "node:test";
import assert from "node:assert/strict";
import { testMutationCapabilityEnabled } from "./mutation-capability.js";

const enabledTestEnvironment = {
  BRIDGE_TEST_MODE: "1",
  BRIDGE_TEST_API_URL: "http://127.0.0.1:43127",
  BRIDGE_TEST_ALLOW_WORKSPACE_MUTATIONS: "1"
};

test("isolated TypeScript integration harness can explicitly opt into legacy mutation paths", () => {
  assert.equal(testMutationCapabilityEnabled("file:///repo/packages/mailbox-agent/src/agent.ts", enabledTestEnvironment), true);
});

test("compiled production agent cannot enable mutations even when every test environment flag is set", () => {
  assert.equal(testMutationCapabilityEnabled("file:///extension/agent/agent.js", enabledTestEnvironment), false);
});

test("source test entrypoint remains fail-closed unless every explicit test flag is present", () => {
  assert.equal(testMutationCapabilityEnabled("file:///repo/packages/mailbox-agent/src/agent.ts", {
    BRIDGE_TEST_MODE: "1",
    BRIDGE_TEST_API_URL: "http://127.0.0.1:43127"
  }), false);
  assert.equal(testMutationCapabilityEnabled("file:///repo/packages/mailbox-agent/src/agent.ts", {
    BRIDGE_TEST_API_URL: "http://127.0.0.1:43127",
    BRIDGE_TEST_ALLOW_WORKSPACE_MUTATIONS: "1"
  }), false);
});
