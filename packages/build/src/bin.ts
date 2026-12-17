#!/usr/bin/env bun
/**
 * The build worker's process: the stackforge CLI starts it on the project's runtime, with the
 * project root as working directory, and speaks worker/1 on its stdin and stdout.
 */
import { createEngine } from "./engine/engine.ts";
import { serveStdio } from "./protocol/stdio.ts";
import pkg from "../package.json" with { type: "json" };

// stdout carries protocol lines only: whatever the app prints while loading goes to stderr.
console.log = console.error;
console.info = console.error;
console.debug = console.error;

const bun = (globalThis as { Bun?: { version: string } }).Bun;
await serveStdio(createEngine({ builderVersion: pkg.version }), {
  worker_version: pkg.version,
  runtime: bun
    ? { name: "bun", version: bun.version }
    : { name: "node", version: process.versions.node },
});
