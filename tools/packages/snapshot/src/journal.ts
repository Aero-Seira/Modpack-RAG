import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { hash } from "./common";
import { runQuery } from "./query";
import { workspaceFile } from "./workspace";
import type { JournalRef, Response } from "./types";
/** Recording failure is reported separately from a successful factual query. */
export function runLoggedQuery(args: string[]): Response {
  const option = (name: string) => {
    const i = args.indexOf("--" + name);
    return i >= 0 && !args[i + 1]?.startsWith("--") ? args[i + 1] : undefined;
  };
  const context = workspaceFile(option("workspace"));
  const directory = path.resolve(
    option("journal") ??
      (context
        ? path.join(path.dirname(context), "queries")
        : path.join(os.tmpdir(), "modpack-rag-queries")),
  );
  const entry_id = randomUUID();
  const journal: JournalRef = {
    entry_id,
    index_path: path.join(directory, "journal.jsonl"),
    response_path: path.join(directory, entry_id + ".json"),
  };
  const started_at = new Date().toISOString();
  let prepared = true;
  try {
    mkdirSync(directory, { recursive: true });
  } catch {
    prepared = false;
  }
  const response = runQuery(args, prepared ? { journal } : {});
  try {
    if (!prepared) throw Error("Query journal directory is not writable");
    const body = JSON.stringify(response) + "\n";
    writeFileSync(journal.response_path, body, { flag: "wx" });
    const exported =
      (response as any).exported_count !== undefined
        ? response.results[0]?.export_path
        : null;
    appendFileSync(
      journal.index_path,
      JSON.stringify({
        entry_id,
        started_at,
        finished_at: new Date().toISOString(),
        cwd: process.cwd(),
        command: {
          executable: process.execPath,
          entry: process.argv[1] ? path.resolve(process.argv[1]) : null,
          args,
        },
        snapshot: response.snapshot,
        comparison: (response as any).comparison
          ? {
              before: (response as any).comparison.before,
              after: (response as any).comparison.after,
            }
          : null,
        summary: response.summary,
        pagination: response.pagination,
        execution: response.execution,
        response_path: journal.response_path,
        response_sha256: hash(body),
        export: exported
          ? {
              path: path.resolve(exported),
              sha256: hash(readFileSync(exported)),
            }
          : null,
        error: response.error ?? null,
      }) + "\n",
    );
  } catch (error: any) {
    delete response.journal;
    (response as any).recording = { status: "failed", message: error.message };
  }
  return response;
}
