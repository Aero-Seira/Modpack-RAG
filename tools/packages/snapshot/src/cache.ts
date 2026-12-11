import { mkdirSync, renameSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { canonical, hash, key, QueryError } from "./common";
import { projectSnapshot, Model } from "./adapters";
import { Snapshot } from "./reader";
import type { Evidence, Projection, Ref } from "./types";
import { KIND_REGISTRIES } from "./types";
import { scanObjectReferences } from "./raw";
const { DatabaseSync } = require("node:sqlite");
const format = "modpack-rag.index.sqlite.v3";
type Section = "projections" | "evidence" | "diagnostics";
/** Indexed derived data. Opening a cache never deserializes the whole model. */
export class ModelStore {
  private db: any;
  private file: string;
  private identity: string;
  private incompleteCounts: Record<string, number> = {};
  constructor(
    private snapshot: Snapshot,
    directory = path.join(os.tmpdir(), "modpack-rag-cache"),
  ) {
    this.identity = canonical({
      snapshot: snapshot.identity.sha256,
      adapter: snapshot.identity.projection_version,
      index: snapshot.identity.index_version,
    });
    this.file = path.join(directory, hash(this.identity) + ".sqlite");
    try {
      mkdirSync(directory, { recursive: true });
      this.open();
      snapshot.onClose(() => this.db?.close());
    } catch (error: any) {
      throw new QueryError("CACHE_FAILED", error.message);
    }
  }
  private open(): void {
    if (existsSync(this.file)) {
      try {
        this.db = new DatabaseSync(this.file, { readOnly: true });
        const meta = Object.fromEntries(
          this.db
            .prepare("SELECT key,value FROM metadata")
            .all()
            .map((r: any) => [r.key, r.value]),
        );
        if (meta.format !== format || meta.identity !== this.identity)
          throw Error("Index identity mismatch");
        const counts = this.db
          .prepare(
            "SELECT section,count(*) AS n FROM records GROUP BY section ORDER BY section",
          )
          .all();
        if (canonical(counts) !== meta.counts)
          throw Error("Index records missing");
        if (
          String(this.db.prepare("SELECT count(*) AS n FROM refs").get().n) !==
          meta.refs
        )
          throw Error("Index references missing");
        this.incompleteCounts = JSON.parse(meta.incomplete);
        return;
      } catch {
        this.quarantine();
      }
    }
    this.build();
    this.db = new DatabaseSync(this.file, { readOnly: true });
  }
  private quarantine(): void {
    this.db?.close();
    this.db = undefined;
    if (existsSync(this.file))
      renameSync(this.file, this.file + ".invalid-" + randomUUID());
  }
  private build(): void {
    const temporary = this.file + ".tmp-" + randomUUID();
    const db = new DatabaseSync(temporary);
    try {
      db.exec(`BEGIN;
        CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE refs(id INTEGER PRIMARY KEY,ref_key TEXT NOT NULL UNIQUE);
        CREATE TABLE records(section TEXT NOT NULL,ordinal INTEGER NOT NULL,source_key INTEGER,target_key INTEGER,target_id TEXT,level TEXT,role TEXT,body TEXT NOT NULL,sha256 TEXT NOT NULL,PRIMARY KEY(section,ordinal));
        CREATE INDEX records_source ON records(section,source_key);
        CREATE INDEX records_target ON records(section,target_key);
        CREATE INDEX records_literal ON records(section,target_id,level);`);
      const insert = db.prepare(
        "INSERT INTO records VALUES (?,?,?,?,?,?,?,?,?)",
      );
      const refs = new Map<string, number>();
      const addRef = db.prepare("INSERT INTO refs VALUES (?,?)");
      const intern = (ref?: Ref): number | null => {
        if (!ref) return null;
        const k = key(ref);
        if (!refs.has(k)) {
          const id = refs.size + 1;
          refs.set(k, id);
          addRef.run(id, k);
        }
        return refs.get(k)!;
      };
      const model = projectSnapshot(this.snapshot, undefined, false);
      model.evidence.push(...scanObjectReferences(this.snapshot));
      for (const section of [
        "diagnostics",
        "evidence",
        "projections",
      ] as Section[]) {
        for (const [ordinal, record] of model[section].entries()) {
          // Projection evidence lives only in the evidence section.
          const value =
            section === "projections"
              ? { ...record, evidence: undefined }
              : record;
          const body = JSON.stringify(value);
          const columns = [
            section,
            ordinal,
            intern(record.source),
            intern(record.target),
            record.target?.id ?? null,
            record.level ?? null,
            record.role ?? null,
            body,
          ];
          insert.run(...columns, hash(JSON.stringify(columns)));
        }
      }
      this.incompleteCounts = {};
      for (const p of model.projections) {
        if (
          p.unknown.length ||
          [p.input_status, p.output_status, p.parameter_status].some(
            (s) => s !== "ok",
          )
        )
          this.incompleteCounts[p.source.kind] =
            (this.incompleteCounts[p.source.kind] ?? 0) + 1;
      }
      const counts = db
        .prepare(
          "SELECT section,count(*) AS n FROM records GROUP BY section ORDER BY section",
        )
        .all();
      const metadata = db.prepare("INSERT INTO metadata VALUES (?,?)");
      for (const [name, value] of Object.entries({
        format,
        identity: this.identity,
        counts: canonical(counts),
        refs: String(refs.size),
        incomplete: JSON.stringify(this.incompleteCounts),
      }))
        metadata.run(name, value);
      db.exec("COMMIT");
      db.close();
      renameSync(temporary, this.file);
    } catch (error) {
      try {
        db.close();
      } catch {}
      throw error;
    } finally {
      rmSync(temporary, { force: true });
      rmSync(temporary + "-journal", { force: true });
    }
  }
  private read(
    section: Section,
    where = "",
    params: unknown[] = [],
    retry = true,
  ): any[] {
    try {
      // ORDER BY ordinal can otherwise make SQLite scan every record in the section.
      const index = where.includes("source_key=") ? "records_source" :
        where.includes("target_key=") ? "records_target" :
        where.includes("target_id=") ? "records_literal" : null;
      return this.db
        .prepare(
          "SELECT * FROM records" + (index ? " INDEXED BY " + index : "") + " WHERE section=? " +
            where +
            " ORDER BY ordinal",
        )
        .all(section, ...params)
        .map((r: any) => {
          const columns = [
            r.section,
            r.ordinal,
            r.source_key,
            r.target_key,
            r.target_id,
            r.level,
            r.role,
            r.body,
          ];
          if (hash(JSON.stringify(columns)) !== r.sha256)
            throw Error("Index record checksum mismatch");
          return JSON.parse(r.body);
        });
    } catch (error: any) {
      if (!retry) throw new QueryError("CACHE_FAILED", error.message);
      try {
        this.quarantine();
        this.open();
        return this.read(section, where, params, false);
      } catch (failure: any) {
        throw new QueryError("CACHE_FAILED", failure.message);
      }
    }
  }
  projection(ref: Ref, includeEvidence = true): Projection | null {
    const projection = this.read(
      "projections",
      "AND source_key=(SELECT id FROM refs WHERE ref_key=?)",
      [key(ref)],
    )[0];
    if (!projection) return null;
    return {
      ...projection,
      evidence: includeEvidence ? this.edges([ref], "out") : [],
    };
  }
  diagnostics(ref?: Ref): any[] {
    return this.read(
      "diagnostics",
      ref ? "AND source_key=(SELECT id FROM refs WHERE ref_key=?)" : "",
      ref ? [key(ref)] : [],
    );
  }
  edges(refs: Ref[], direction: "in" | "out", level = "all"): Evidence[] {
    const result: Evidence[] = [];
    for (const ref of refs) {
      const rows = this.read(
        "evidence",
        direction === "out"
          ? "AND source_key=(SELECT id FROM refs WHERE ref_key=?)"
          : "AND target_id=?",
        [direction === "out" ? key(ref) : ref.id],
      ) as Evidence[];
      for (const edge of rows) {
        if (
          direction === "out" ||
          key(edge.target) === key(ref) ||
          (edge.level === "raw_reference" &&
            (ref.kind === "reference" ||
              (edge.target.kind === "reference" &&
                (ref.kind === "tag"
                  ? edge.reference_type === "tag"
                  : edge.reference_type === "id"))))
        )
          result.push(edge);
      }
      // Resolve tag membership at query time, including opaque lexical references.
      if (
        direction === "in" &&
        ref.kind !== "tag" &&
        ref.kind !== "reference"
      ) {
        const registry = KIND_REGISTRIES[ref.kind];
        if (registry)
          for (const t of this.snapshot.db
            .prepare(
              "SELECT tag_id FROM tag_members WHERE registry=? AND member_id=? ORDER BY tag_id",
            )
            .all(registry, ref.id)) {
            const tag: Ref = { kind: "tag", registry, id: t.tag_id };
            for (const edge of this.read(
              "evidence",
              "AND target_key=(SELECT id FROM refs WHERE ref_key=?)",
              [key(tag)],
            ) as Evidence[]) {
              if (
                edge.level === "raw_reference" ||
                (edge.level === "interpreted" &&
                  ["input", "loot", "container"].includes(edge.role))
              )
                result.push({
                  ...edge,
                  target: ref,
                  via: [...edge.via, tag],
                  resolved: true,
                });
            }
          }
      }
    }
    if (direction === "out") {
      for (const edge of [...result]) {
        if (
          edge.target.kind !== "tag" ||
          edge.level !== "interpreted" ||
          !["input", "loot", "container"].includes(edge.role)
        )
          continue;
        const registry = edge.target.registry;
        const kind = Object.entries(KIND_REGISTRIES).find(
          ([, value]) => value === registry,
        )?.[0];
        if (!kind) continue;
        for (const row of this.snapshot.db
          .prepare(
            "SELECT member_id FROM tag_members WHERE registry=? AND tag_id=? ORDER BY member_id",
          )
          .all(registry, edge.target.id))
          result.push({
            ...edge,
            target: { kind, id: row.member_id } as Ref,
            via: [...edge.via, edge.target],
            resolved: true,
          });
      }
    }
    const unique = new Map(
      result
        .filter((e) => level === "all" || e.level === level)
        .map((e) => [canonical(e), e]),
    );
    return [...unique.entries()]
      .sort(([a], [b]) => a.localeCompare(b, "en"))
      .map(([, e]) => e);
  }
  /** Only bulk comparison requests materialize every projection. */
  model(): Model {
    const evidence = this.read("evidence") as Evidence[];
    const grouped = new Map<string, Evidence[]>();
    for (const e of evidence) {
      const k = key(e.source);
      const list = grouped.get(k) ?? [];
      list.push(e);
      grouped.set(k, list);
    }
    return {
      version: this.snapshot.identity.projection_version,
      evidence,
      diagnostics: this.diagnostics(),
      projections: this.read("projections").map((p) => ({
        ...p,
        evidence: grouped.get(key(p.source)) ?? [],
      })),
    };
  }
  incomplete(kinds?: string[]): number {
    return Object.entries(this.incompleteCounts)
      .filter(([kind]) => !kinds || kinds.includes(kind))
      .reduce((n, [, count]) => n + count, 0);
  }
}
export function cachedModel(snapshot: Snapshot, directory?: string): Model {
  return new ModelStore(snapshot, directory).model();
}
