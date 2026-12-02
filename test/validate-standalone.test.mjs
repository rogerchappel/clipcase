import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";

const validationScript = new URL("../scripts/validate.sh", import.meta.url);

async function runWithPath(path) {
  return spawnSync("/bin/bash", [fileURLToPath(validationScript)], {
    encoding: "utf8",
    env: { ...process.env, PATH: path },
  });
}

test("standalone validate skips cleanly when agent-qc is unavailable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "clipcase-validate-empty-"));
  try {
    const result = await runWithPath(dir);
    assert.equal(result.status, 0, result.stderr ?? result.error?.message ?? result.signal);
    assert.equal(result.stdout, "agent-qc not installed; skipping\n");
    assert.equal(result.stderr, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("standalone validate runs agent-qc ready when available", async () => {
  const dir = await mkdtemp(join(tmpdir(), "clipcase-validate-agent-qc-"));
  try {
    const executable = join(dir, "agent-qc");
    await writeFile(executable, '#!/bin/sh\nprintf "called:%s\\n" "$*"\n');
    await chmod(executable, 0o755);
    const result = await runWithPath(dir);
    assert.equal(result.status, 0, result.stderr ?? result.error?.message ?? result.signal);
    assert.equal(result.stdout, "called:ready\n");
    assert.equal(result.stderr, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
