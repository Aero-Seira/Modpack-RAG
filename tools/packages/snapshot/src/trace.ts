import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  linkSync,
  rmSync,
  renameSync,
  existsSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { canonical, hash, key, QueryError } from "./common";
import { Query, Options, numeric, ref } from "./query";
import type { Ref } from "./types";
export function trace(
  query: Query,
  options: Options,
): {
  results: any[];
  execution: any;
} {
  query.requireModel();
  if ((options.policy ?? "production-impact") !== "production-impact")
    throw new QueryError(
      "INVALID_ARGUMENT",
      "Only production-impact is supported",
    );
  const policy = {
    depth: numeric(options, "max-depth", 4, 0, 100),
    nodes: numeric(options, "max-nodes", 1000, 1, 100000),
    fanout: numeric(options, "max-fanout", 100, 1, 100000),
    time: numeric(options, "time-ms", 1000, 0, 60000),
  };
  const seed = ref(options);
  const identity = { snapshot: query.snapshot.identity, seed, policy };
  const directory = path.join(
    options["cache-dir"] || path.join(os.tmpdir(), "modpack-rag-cache"),
    "traces",
  );
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, hash(canonical(identity)) + ".json");
  if (existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, "utf8"));
      if (stored.sha256 === hash(canonical(stored.result)))
        return stored.result;
      throw Error("Trace cache checksum mismatch");
    } catch {
      try {
        renameSync(file, file + ".invalid-" + randomUUID());
      } catch (error: any) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  const visited = new Set([key(seed)]);
  const results: any[] = [{ ref: seed, depth: 0, via: null }];
  const queue = [{ ref: seed, depth: 0 }];
  const stops: any[] = [];
  const limits = new Set<string>();
  const begin = performance.now();
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    const raw = query
      .edges(
        [node.ref],
        node.ref.kind === "recipe" ? "out" : "in",
        "interpreted",
      )
      .filter(
        (e) =>
          e.source.kind === "recipe" &&
          e.resolved &&
          (node.ref.kind === "recipe"
            ? e.role === "output" && (e.count === null || e.count > 0)
            : ["input", "catalyst", "predicate"].includes(e.role)),
      )
      .map((e) => ({
        target: node.ref.kind === "recipe" ? e.target : e.source,
        evidence: e,
      }));
    raw.sort(
      (a, b) =>
        key(a.target).localeCompare(key(b.target), "en") ||
        canonical(a.evidence).localeCompare(canonical(b.evidence), "en"),
    );
    const grouped = new Map<string, any>();
    for (const edge of raw) {
      const id = key(edge.target);
      if (!grouped.has(id))
        grouped.set(id, { target: edge.target, evidence: [] });
      grouped.get(id).evidence.push(edge.evidence);
    }
    const edges = [...grouped.values()];
    const stop = (reason: string, edge?: any) => {
      limits.add(reason);
      stops.push({
        node: node.ref,
        rule: edge?.evidence?.[0]?.source ?? null,
        target: edge?.target ?? null,
        reason,
      });
    };
    if (performance.now() - begin >= policy.time) {
      stop("time");
      for (const remaining of queue.slice(i + 1))
        stops.push({ node: remaining.ref, rule: null, reason: "time" });
      break;
    }
    if (node.depth >= policy.depth) {
      if (edges.some((e) => !visited.has(key(e.target)))) stop("depth");
      continue;
    }
    if (edges.length > policy.fanout)
      for (const edge of edges.slice(policy.fanout)) stop("fanout", edge);
    for (const edge of edges.slice(0, policy.fanout)) {
      const id = key(edge.target);
      if (visited.has(id)) continue;
      if (visited.size >= policy.nodes) {
        stop("nodes", edge);
        continue;
      }
      if (performance.now() - begin >= policy.time) {
        stop("time", edge);
        continue;
      }
      visited.add(id);
      results.push({
        ref: edge.target,
        depth: node.depth + 1,
        via: { from: node.ref, evidence: edge.evidence },
      });
      queue.push({ ref: edge.target, depth: node.depth + 1 });
    }
  }
  const result = {
    results,
    execution: {
      finished: true,
      truncated: limits.size > 0,
      limits: [...limits].sort(),
      stops,
    },
  };
  const temp = file + ".tmp-" + randomUUID();
  writeFileSync(
    temp,
    JSON.stringify({ sha256: hash(canonical(result)), result }),
    { flag: "wx" },
  );
  try {
    linkSync(temp, file);
  } catch (error: any) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    rmSync(temp, { force: true });
  }
  const winner = JSON.parse(readFileSync(file, "utf8"));
  if (winner.sha256 !== hash(canonical(winner.result)))
    throw new QueryError("CACHE_FAILED", "Trace cache content mismatch");
  return winner.result;
}
