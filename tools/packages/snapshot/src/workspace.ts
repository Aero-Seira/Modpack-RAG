import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Snapshot } from "./reader";
import { QueryError } from "./common";
import type { Options } from "./query";
const relative = ".modpack-rag/context.json";
export function workspaceFile(directory = process.cwd()): string | undefined {
  for (
    let current = path.resolve(directory);
    ;
    current = path.dirname(current)
  ) {
    const file = path.join(current, relative);
    if (existsSync(file)) return file;
    const legacy = path.join(current, ".modpack-data/context.json");
    if (existsSync(legacy)) return legacy;
    if (path.dirname(current) === current) return undefined;
  }
}
export function resolveContext(options: Options): Options {
  if (options.snapshot) return options;
  const file = workspaceFile(options.workspace);
  if (file) {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (!["modpack-rag.workspace", "modpack-data.workspace"].includes(data.format) || data.version !== 1)
      throw new QueryError("INVALID_ARGUMENT", "Invalid workspace context");
    return {
      ...options,
      __snapshot_sha256: data.sha256,
      snapshot: data.snapshot,
      ...(!options.supplement && data.supplement
        ? { supplement: data.supplement }
        : {}),
      "cache-dir":
        options["cache-dir"] ?? path.join(path.dirname(file), "cache"),
      journal: options.journal ?? path.join(path.dirname(file), "queries"),
    };
  }
  const directory = options.workspace ?? process.cwd();
  const automatic = ["modpack-rag/latest.json", "dl-exporter/latest.json"]
    .map(file => path.resolve(directory, file))
    .find(file => existsSync(file));
  if (automatic) {
    const bound = bindWorkspace({ ...options, snapshot: automatic });
    bound.close();
    return resolveContext(options);
  }
  throw new QueryError(
    "SNAPSHOT_NOT_FOUND",
    "No snapshot bound. Run use --snapshot <latest.json|snapshot.sqlite> once in the pack workspace.",
  );
}
export function bindWorkspace(options: Options): Snapshot {
  if (!options.snapshot)
    throw new QueryError("INVALID_ARGUMENT", "use requires --snapshot");
  const snapshot = new Snapshot(options.snapshot, options.supplement);
  try {
    const directory = path.resolve(
      options.workspace ?? process.cwd(),
      ".modpack-rag",
    );
    mkdirSync(directory, { recursive: true });
    const context = {
      format: "modpack-rag.workspace",
      version: 1,
      snapshot: snapshot.file,
      sha256: snapshot.identity.sha256,
      uuid: snapshot.identity.uuid,
      supplement: options.supplement
        ? path.resolve(options.supplement)
        : (snapshot.supplementFile ?? null),
    };
    const temp = path.join(directory, "context-" + randomUUID() + ".tmp");
    writeFileSync(temp, JSON.stringify(context, null, 2) + "\n");
    renameSync(temp, path.join(directory, "context.json"));
    // This private workspace directory never contributes generated data to Git.
    writeFileSync(path.join(directory, ".gitignore"), "*\n");
    return snapshot;
  } catch (error) {
    snapshot.close();
    throw error;
  }
}
