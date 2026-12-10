#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDir = await mkdtemp(join(tmpdir(), "clipcase-pack-smoke-"));

try {
  const output = execFileSync(
    "npm",
    ["pack", "--pack-destination", tempDir, "--json"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"]
    }
  );

  const [pack] = JSON.parse(output);
  const publishedFiles = new Set(pack.files.map((file) => file.path));
  const expectedFiles = [
    "dist/src/cli.js",
    "dist/src/index.js",
    "README.md",
    "LICENSE",
    "CHANGELOG.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "scripts/smoke.sh"
  ];
  const missing = expectedFiles.filter((file) => !publishedFiles.has(file));
  const forbiddenFiles = [
    "test/cli.test.ts",
    "test/clipcase.test.ts",
    "test/release-tag.test.ts",
    "test/validate-script.test.mjs",
    "test/validate-standalone.test.mjs",
    "fixtures/secret.txt",
    "examples/bug-handoff/repro.txt",
    "examples/bug-handoff/terminal.txt"
  ];
  const includedForbiddenFiles = forbiddenFiles.filter((file) => publishedFiles.has(file));
  const packedTests = [...publishedFiles].filter((file) => file.startsWith("test/"));
  const secretFixture = publishedFiles.has("fixtures/secret.txt") ? "fixtures/secret.txt" : null;
  const secretFixtureContent = secretFixture
    ? await readFile(join(process.cwd(), secretFixture), "utf8")
    : "";
  const secretLikeFixtureContent = /(?:api[_-]?key|token|password|secret)\s*[:=]\s*[^\s"']{8,}/i.test(
    secretFixtureContent
  );

  if (missing.length > 0) {
    console.error("clipcase package smoke failed; missing expected file(s):");
    for (const file of missing) {
      console.error(`- ${file}`);
    }
    process.exit(1);
  }

  if (includedForbiddenFiles.length > 0 || packedTests.length > 0) {
    console.error("clipcase package smoke failed; test-only file(s) were packed:");
    for (const file of [...new Set([...includedForbiddenFiles, ...packedTests])]) {
      console.error(`- ${file}`);
    }
    process.exit(1);
  }

  if (secretLikeFixtureContent) {
    console.error("clipcase package smoke failed; a packed fixture contains secret-like content:");
    console.error(`- ${secretFixture}`);
    process.exit(1);
  }

  if (secretFixture && !secretLikeFixtureContent) {
    console.error("clipcase package smoke failed; the test-only secret fixture no longer exercises the guard:");
    console.error(`- ${secretFixture}`);
    process.exit(1);
  }

  if (!publishedFiles.has("fixtures/repro.txt")) {
    throw new Error("clipcase package smoke failed; public repro fixture is missing");
  }

  const installDir = join(tempDir, "install");
  execFileSync("npm", ["install", "--prefix", installDir, join(tempDir, pack.filename)], {
    stdio: ["ignore", "ignore", "inherit"]
  });

  const binPath = join(installDir, "node_modules", ".bin", "clipcase");
  const help = execFileSync(binPath, { encoding: "utf8" });
  if (!help.includes("clipcase init")) {
    throw new Error("installed CLI help did not include expected init usage");
  }

  console.log(
    `clipcase package smoke passed with ${pack.files.length} packed file(s) and installed CLI help.`
  );
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
