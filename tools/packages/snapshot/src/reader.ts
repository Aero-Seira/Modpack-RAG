import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  ADAPTER_VERSION,
  INDEX_VERSION,
  FORMAT,
  QueryError,
  fileHash,
  parseJson,
} from "./common";
import type { SnapshotIdentity, FactObject } from "./types";
import { validateSupplement } from "./names";
// node:sqlite is built in on the pinned Node 24. The baseline uses @types/node 20.
const { DatabaseSync } = require("node:sqlite");
export class Snapshot {
  db: any;
  identity!: SnapshotIdentity;
  manifest!: Record<string, string>;
  file: string;
  supplement: any = null;
  supplementFile?: string;
  private closers: (() => void)[] = [];
  onClose(close: () => void): void {
    this.closers.push(close);
  }
  constructor(input: string, supplement?: string) {
    let file = path.resolve(input);
    let publication: any;
    let latest: any;
    try {
      if (!existsSync(file))
        throw new QueryError(
          "SNAPSHOT_NOT_FOUND",
          `Snapshot not found: ${file}`,
        );
      if (statSync(file).isDirectory())
        file = path.join(
          file,
          existsSync(path.join(file, "publication.json"))
            ? "publication.json"
            : "latest.json",
        );
      if (file.endsWith(".json")) {
        let data = JSON.parse(readFileSync(file, "utf8"));
        if (data.publication) {
          latest = data;
          file = path.resolve(path.dirname(file), data.publication);
          data = JSON.parse(readFileSync(file, "utf8"));
        }
        publication = data;
        if (data.database !== "snapshot.sqlite")
          throw new QueryError(
            "INVALID_SNAPSHOT",
            "Invalid publication database",
          );
        file = path.join(path.dirname(file), data.database);
      } else {
        const sidecar = path.join(path.dirname(file), "publication.json");
        if (existsSync(sidecar))
          publication = JSON.parse(readFileSync(sidecar, "utf8"));
      }
      this.file = file;
      const sha256 = fileHash(file);
      if (publication && publication.sha256 !== sha256)
        throw new QueryError(
          "HASH_MISMATCH",
          "Database differs from publication hash",
        );
      this.db = new DatabaseSync(file, { readOnly: true });
      this.db.exec("PRAGMA query_only=ON");
      const tables = new Set(
        this.db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r: any) => r.name),
      );
      if (tables.has("schema_version"))
        throw new QueryError(
          "UNSUPPORTED_FORMAT",
          "Legacy schema 3 is unsupported; collect a v1 snapshot",
        );
      if (!tables.has("manifest"))
        throw new QueryError("INVALID_SNAPSHOT", "Manifest missing");
      this.manifest = Object.fromEntries(
        this.rows("manifest").map((r) => [r.key, r.value]),
      );
      if (
        ![FORMAT, "modpack-data.snapshot"].includes(this.manifest.format) ||
        this.manifest.format_version !== "1"
      )
        throw new QueryError(
          "UNSUPPORTED_FORMAT",
          "Unsupported format or version; collect a v1 snapshot",
        );
      for (const t of [
        "data_dictionary",
        "mods",
        "capabilities",
        "objects",
        "tags",
        "tag_members",
        "recipes",
        "sources",
        "expressions",
        "observations",
        "bindings",
        "diagnostics",
      ])
        if (!tables.has(t))
          throw new QueryError("INVALID_SNAPSHOT", `Missing table: ${t}`);
      if (!this.manifest.capture_uuid)
        throw new QueryError("INVALID_SNAPSHOT", "Capture UUID missing");
      for (const name of [
        "session_uuid",
        "started_at",
        "finished_at",
        "minecraft_version",
        "neoforge_version",
        "exporter_version",
        "environment",
        "resource_generation",
        "consistency_scope",
        "enabled_packs",
        "resource_body_digest_status",
      ])
        if (!this.manifest[name])
          throw new QueryError(
            "INVALID_SNAPSHOT",
            `Required manifest field missing: ${name}`,
          );
      if (
        publication &&
        (publication.uuid !== this.manifest.capture_uuid ||
          publication.format !== this.manifest.format ||
          publication.version !== 1)
      )
        throw new QueryError(
          "INVALID_SNAPSHOT",
          "Publication identity mismatch",
        );
      if (
        latest &&
        (latest.sha256 !== sha256 || latest.uuid !== this.manifest.capture_uuid)
      )
        throw new QueryError(
          "HASH_MISMATCH",
          "Latest pointer identity mismatch",
        );
      if (
        this.db.prepare("PRAGMA integrity_check").get().integrity_check !==
          "ok" ||
        this.db.prepare("PRAGMA foreign_key_check").all().length
      )
        throw new QueryError(
          "INVALID_SNAPSHOT",
          "SQLite integrity/foreign key validation failed",
        );
      if (
        this.db
          .prepare(
            "SELECT id FROM recipes EXCEPT SELECT id FROM objects WHERE kind='recipe'",
          )
          .all().length
      )
        throw new QueryError("INVALID_SNAPSHOT", "Recipe identity missing");
      const capabilities = this.rows("capabilities");
      for (const kind of [
        "item",
        "block",
        "fluid",
        "entity",
        "recipe",
        "loot_table",
      ])
        if (!capabilities.some((c) => c.domain === kind))
          throw new QueryError(
            "INVALID_SNAPSHOT",
            `Capability inventory missing: ${kind}`,
          );
      for (const c of capabilities) {
        if (
          [c.attempted, c.retained, c.failed, c.partial].some((n) => n < 0) ||
          c.failed + c.partial > c.retained ||
          (c.inventory_known && c.attempted !== c.retained)
        )
          throw new QueryError(
            "INVALID_SNAPSHOT",
            `Invalid capability counts: ${c.domain}`,
          );
        if (
          ["item", "block", "fluid", "entity", "recipe", "loot_table"].includes(
            c.domain,
          ) &&
          this.db
            .prepare("SELECT count(*) AS n FROM objects WHERE kind=?")
            .get(c.domain).n !== c.retained
        )
          throw new QueryError(
            "INVALID_SNAPSHOT",
            `Inventory mismatch: ${c.domain}`,
          );
        if (
          parseJson(c.details_json)?.aggregate === "worldgen" &&
          this.db
            .prepare("SELECT count(*) AS n FROM objects WHERE kind=?")
            .get(c.domain).n !== c.retained
        )
          throw new QueryError(
            "INVALID_SNAPSHOT",
            `Worldgen inventory mismatch: ${c.domain}`,
          );
        if (
          c.domain.startsWith("tag:") &&
          this.db
            .prepare("SELECT count(*) AS n FROM tags WHERE registry=?")
            .get(c.domain.slice(4)).n !== c.retained
        )
          throw new QueryError(
            "INVALID_SNAPSHOT",
            `Tag inventory mismatch: ${c.domain}`,
          );
      }
      this.identity = {
        uuid: this.manifest.capture_uuid,
        sha256,
        format: this.manifest.format,
        version: 1,
        projection_version: ADAPTER_VERSION,
        index_version: INDEX_VERSION,
        supplement_sha256: null,
        current_game_state: "not_checked",
      };
      if (
        !supplement &&
        existsSync(path.join(path.dirname(file), "supplement.json"))
      )
        supplement = path.join(path.dirname(file), "supplement.json");
      if (supplement) {
        this.supplementFile = path.resolve(supplement);
        try { this.supplement = JSON.parse(readFileSync(supplement, "utf8")); }
        catch (error: any) { throw new QueryError("INVALID_SUPPLEMENT", "Cannot read supplement JSON: " + error.message); }
        validateSupplement(this.supplement, sha256);
        this.identity.supplement_sha256 = fileHash(supplement);
      }
    } catch (error: any) {
      this.db?.close();
      if (error instanceof QueryError) throw error;
      throw new QueryError("INVALID_SNAPSHOT", error.message);
    }
  }
  rows(table: string): any[] {
    if (!/^[a-z_]+$/.test(table))
      throw new QueryError("INVALID_ARGUMENT", "Invalid table");
    return this.db.prepare(`SELECT * FROM ${table}`).all();
  }
  objects(options: Record<string, string> = {}): FactObject[] {
    const clauses: string[] = [];
    const params: string[] = [];
    for (const name of ["kind", "id"])
      if (options[name]) {
        clauses.push(name + "=?");
        params.push(options[name]);
      }
    if (options.mod) {
      clauses.push("namespace=?");
      params.push(options.mod);
    }
    return this.db
      .prepare(
        "SELECT * FROM objects" +
          (clauses.length ? " WHERE " + clauses.join(" AND ") : ""),
      )
      .all(...params)
      .map(({ attributes_json, ...row }: any) => ({
        ...row,
        attributes: parseJson(attributes_json),
      }));
  }
  close(): void {
    for (const close of this.closers.splice(0)) close();
    this.db.close();
  }
}
