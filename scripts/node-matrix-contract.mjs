#!/usr/bin/env node

import { readFile } from "node:fs/promises";

const packageJson = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8")
);
const workflow = await readFile(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8"
);

const range = packageJson.engines?.node;
if (typeof range !== "string") {
  throw new Error("node matrix contract failed: package.json engines.node must be a string");
}

const supportedMajors = new Set();
for (const clause of range.split(/\s*\|\|\s*/)) {
  const match = clause.match(/^\s*>=\s*(\d+)(?:\.\d+)*\s*<\s*(\d+)(?:\.\d+)*\s*$/);
  if (!match) {
    throw new Error(`node matrix contract failed: unsupported engines.node range clause: ${clause}`);
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (end <= start || end - start > 100) {
    throw new Error(`node matrix contract failed: invalid engines.node range clause: ${clause}`);
  }
  for (let major = start; major < end; major += 1) supportedMajors.add(major);
}

const matrixMatch = workflow.match(/^\s{8}node-version:\s*\[([^\]]*)\]\s*$/m);
if (!matrixMatch) {
  throw new Error("node matrix contract failed: CI must define a literal node-version matrix");
}
const matrixValues = matrixMatch[1].split(",").map((value) => value.trim());
if (matrixValues.some((value) => !/^\d+$/.test(value))) {
  throw new Error("node matrix contract failed: CI node-version values must be integer majors");
}
const matrixMajors = matrixValues.map(Number);
const uniqueMatrix = new Set(matrixMajors);
if (
  uniqueMatrix.size !== matrixMajors.length ||
  uniqueMatrix.size !== supportedMajors.size ||
  [...supportedMajors].some((major) => !uniqueMatrix.has(major))
) {
  throw new Error(
    `node matrix contract failed: package supports [${[...supportedMajors].sort((a, b) => a - b)}], CI tests [${matrixMajors}]`
  );
}

console.log(`node matrix contract passed for Node ${[...supportedMajors].sort((a, b) => a - b).join(", ")}`);
