#!/usr/bin/env node
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
try {
  const { serve } = require("../packages/snapshot/dist/mcp.js");
  await serve(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
