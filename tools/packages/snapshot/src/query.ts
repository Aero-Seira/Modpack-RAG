import { writeFileSync, readFileSync } from "node:fs";
import { Snapshot } from "./reader";
import { ModelStore } from "./cache";
import { adapterRegistry, Model, projectSnapshot } from "./adapters";
import { canonical, hash, key, parseJson, pointer, QueryError } from "./common";
import type {
  Coverage,
  Ref,
  Response,
  JournalRef,
  Projection,
  Evidence,
} from "./types";
import { OBJECT_KINDS, KIND_REGISTRIES, WORLDGEN_REGISTRIES } from "./types";
import { facets, lookup, setOperation } from "./search";
import { trace } from "./trace";
import { tree } from "./tree";
import { audit } from "./audit";
import { path } from "./path";
import { substitutes } from "./substitutes";
import { discover } from "./discovery";
import { diff } from "./diff";
import { related, inspect, compare, summarizeDiff } from "./tasks";
import { resolveContext, bindWorkspace } from "./workspace";
import { summarize } from "./summary";
import { displayName, nameVariants } from "./names";
export type Options = Record<string, string>;
export function numeric(
  options: Options,
  name: string,
  fallback: number,
  min = 1,
  max = 1000000,
): number {
  if (options[name] === undefined) return fallback;
  const n = Number(options[name]);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new QueryError(
      "INVALID_ARGUMENT",
      `--${name} must be an integer in ${min}..${max}; received ${JSON.stringify(options[name])}`,
    );
  return n;
}
export function ref(options: Options, allowReference = false): Ref {
  const kind = options.kind as any;
  if (
    ![
      ...OBJECT_KINDS,
      "tag",
      ...(allowReference ? ["reference"] : []),
    ].includes(kind) ||
    !options.id
  )
    throw new QueryError("INVALID_ARGUMENT", "--kind and --id are required");
  if (kind === "tag") {
    if (!options.registry)
      throw new QueryError(
        "INVALID_ARGUMENT",
        "Tag identity requires --registry",
      );
    return { kind, registry: options.registry, id: options.id };
  }
  return { kind, id: options.id };
}
export class Query {
  private storeValue?: ModelStore;
  private modelValue?: Model;
  private projected = new Map<string, Projection>();
  private localDiagnostics: any[] = [];
  private scopeKinds = new Set<string>();
  private scopeProjections = new Set<string>();
  beginScope(): void {
    this.scopeKinds.clear();
    this.scopeProjections.clear();
  }
  edges(refs: Ref[], direction: "in" | "out", level = "all"): Evidence[] {
    const edges = this.store.edges(refs, direction, level);
    for (const edge of edges) this.scopeKinds.add(edge.source.kind);
    return edges;
  }
  cacheError: string | null = null;
  constructor(
    public snapshot: Snapshot,
    private cache?: string,
  ) {}
  get objects(): any[] {
    return this.snapshot.objects();
  }
  get store(): ModelStore {
    try {
      return (this.storeValue ??= new ModelStore(this.snapshot, this.cache));
    } catch (error: any) {
      this.cacheError = error.message;
      throw error;
    }
  }
  get model(): Model {
    return (this.modelValue ??= this.store.model());
  }
  requireModel(): void {
    void this.store;
  }
  projection(identity: Ref): Projection | null {
    if (identity.kind === "tag" || identity.kind === "reference") return null;
    const k = key(identity);
    this.scopeProjections.add(k);
    if (this.projected.has(k)) return this.projected.get(k)!;
    if (
      ![
        "recipe",
        "loot_table",
        "loot_modifier",
        "data_map",
        ...Object.keys(WORLDGEN_REGISTRIES),
      ].includes(identity.kind)
    )
      return null;
    if (this.storeValue) {
      const p = this.storeValue.projection(identity);
      if (p) this.projected.set(k, p);
      return p;
    }
    // Loot expansion needs the referenced tables; recipe details need only their own expression.
    const refs =
      identity.kind === "loot_table"
        ? this.snapshot
            .objects({ kind: "loot_table" })
            .map((o) => ({ kind: o.kind, id: o.id }) as Ref)
        : [identity];
    const model = projectSnapshot(this.snapshot, refs);
    for (const p of model.projections) this.projected.set(key(p.source), p);
    this.localDiagnostics.push(...model.diagnostics);
    return this.projected.get(k) ?? null;
  }
  coverage(command = "overview", options: Options = {}): Coverage {
    if (command === "use")
      return { status: "ok", domains: [], unexplained: 0, gaps: [] };
    if (command === "substitutes")
      return this.coverage("show", { kind: "recipe", id: options.recipe ?? options.id });
    const global = command === "overview" || command === "diff";
    const relations = [
      "references",
      "sources",
      "uses",
      "inspect",
      "compare",
      "trace", "tree", "path", "similar", "duplicates", "semantic-index",
    ].includes(command);
    const requested =
      options.kind ??
      (["sources", "uses", "inspect", "compare"].includes(command)
        ? "item"
        : undefined);
    const kinds = relations
      ? [
          "recipe",
          "loot_table",
          "loot_modifier",
          "data_map",
          ...this.scopeKinds,
          ...(["inspect", "compare"].includes(command) && requested
            ? [requested]
            : []),
          ...(requested && requested in WORLDGEN_REGISTRIES
            ? Object.keys(WORLDGEN_REGISTRIES)
            : []),
        ]
      : requested
        ? [requested]
        : [];
    const domainNames = new Set([
      ...kinds,
      ...(relations ? ["global_loot_modifiers", "block_interactions"] : []),
      ...(options.tag
        ? [
            `tag:${KIND_REGISTRIES[requested as keyof typeof KIND_REGISTRIES] ?? "minecraft:item"}`,
          ]
        : []),
    ]);
    if (requested === "tag") domainNames.add("tag:" + options.registry);
    // A prior batch request may already have opened the index. Count its gaps
    // only for checks that actually inspect projected rules or evidence.
    let auditRules = false;
    if (command === "audit") {
      const checks = options.checks?.split(",").map((s) => s.trim());
      auditRules = !checks || checks.some((check) =>
        ["missing_references", "empty_tags", "unverified_adapters"].includes(check),
      );
      if (checks && !auditRules && !checks.includes("capture_diagnostics")) {
        if (checks.includes("duplicate_names")) domainNames.add("item");
        if (checks.includes("dangling_bindings"))
          for (const kind of ["block", "entity", "loot_table"]) domainNames.add(kind);
      }
    }
    let domains = this.snapshot
      .rows("capabilities")
      .filter((d) => global || !domainNames.size || domainNames.has(d.domain))
      .map(({ details_json, ...r }) => ({
        ...r,
        ...(global ? { details: parseJson(details_json) } : {}),
      }));
    if (global && this.storeValue)
      domains = domains.map((d) => ({
        ...d,
        unexplained: this.storeValue!.incomplete(
          d.domain === "worldgen"
            ? Object.keys(WORLDGEN_REGISTRIES)
            : [d.domain],
        ),
      }));
    if (!global && !relations && options.id && requested) {
      const objects = this.allObjects({
        kind: requested,
        registry: options.registry,
      }).filter((o) => options.id.split(",").includes(o.id));
      domains = domains.map((d) => ({
        ...d,
        status: objects.some((o) => o.status !== "ok")
          ? "partial"
          : d.inventory_known
            ? "ok"
            : d.status,
        retained: objects.length,
      }));
    }
    const selected = [...this.projected.values()]
      .filter((p) => this.scopeProjections.has(key(p.source)))
      .filter((p) => !requested || p.source.kind === requested)
      .filter(
        (p) => !options.id || options.id.split(",").includes(p.source.id),
      );
    const unexplained =
      (relations || auditRules) && this.storeValue
        ? this.storeValue.incomplete(auditRules ? undefined : kinds)
        : selected.filter(
            (p) =>
              p.unknown.length ||
              [p.input_status, p.output_status, p.parameter_status].some(
                (s) => s !== "ok",
              ),
          ).length;
    const gaps = domains
      .filter((d) => d.status !== "ok")
      .map((d) => `${d.domain}: ${d.status}`);
    if (unexplained)
      gaps.push(`${unexplained} relevant rule projections are incomplete`);
    if (this.cacheError)
      gaps.push("Semantic cache unavailable: " + this.cacheError);
    return {
      status: gaps.length ? "partial" : "ok",
      domains: global
        ? domains
        : domains.map((d) => ({ domain: d.domain, status: d.status })),
      unexplained,
      gaps,
    };
  }
  allObjects(options: Options = {}): any[] {
    const objects =
      options.kind === "tag" ? [] : this.snapshot.objects(options);
    if (options.kind && options.kind !== "tag") return objects;
    const clauses: string[] = [];
    const params: string[] = [];
    for (const name of ["id", "registry"])
      if (options[name]) {
        clauses.push(name + "=?");
        params.push(options[name]);
      }
    return [
      ...objects,
      ...this.snapshot.db
        .prepare(
          "SELECT * FROM tags" +
            (clauses.length ? " WHERE " + clauses.join(" AND ") : ""),
        )
        .all(...params)
        .map((t: any) => ({
          kind: "tag",
          id: t.id,
          registry: t.registry,
          namespace: t.id.split(":")[0],
          status: t.status,
          members_known: !!t.members_known,
          attributes: {},
        })),
    ];
  }
  name(object: any, lang?: string, view = "effective"): any {
    return displayName(this.snapshot.supplement, object, lang, view);
  }
  filtered(options: Options): any[] {
    if (options.kind && ![...OBJECT_KINDS, "tag"].includes(options.kind as any))
      throw new QueryError("INVALID_ARGUMENT", "Unknown object kind");
    return this.allObjects(options)
      .filter((o) => {
        if (options.kind && o.kind !== options.kind) return false;
        if (
          options.registry &&
          (o.registry ?? o.attributes.registry) !== options.registry
        )
          return false;
        if (options.id && o.id !== options.id) return false;
        if (options.mod && o.namespace !== options.mod) return false;
        if (
          options.type &&
          (o.kind === "recipe"
            ? !this.snapshot.db
                .prepare(
                  "SELECT 1 FROM recipes WHERE id=? AND (runtime_type=? OR serializer=?)",
                )
                .get(o.id, options.type, options.type)
            : (o.attributes.serializer ?? o.attributes.type) !== options.type)
        )
          return false;
        if (
          options.tag &&
          !this.snapshot.db
            .prepare(
              "SELECT 1 FROM tag_members WHERE registry=? AND tag_id=? AND member_id=?",
            )
            .get(
              KIND_REGISTRIES[o.kind as keyof typeof KIND_REGISTRIES] ?? "",
              options.tag,
              o.id,
            )
        )
          return false;
        if (options.component) {
          const row = this.snapshot.db
            .prepare(
              "SELECT value_json FROM observations WHERE kind=? AND object_id=? AND pointer='/default_components' AND status IN ('ok','partial')",
            )
            .get(o.kind, o.id);
          if (
            !row ||
            !Object.prototype.hasOwnProperty.call(
              parseJson(row.value_json) ?? {},
              options.component,
            )
          )
            return false;
        }
        for (const mode of ["has", "where"])
          if (options[mode]) {
            const input = options[mode];
            const split = mode === "where" ? input.indexOf("=") : -1;
            if (mode === "where" && split < 0)
              throw new QueryError(
                "INVALID_ARGUMENT",
                "--where expects observation#pointer=JSON",
              );
            const selector = split < 0 ? input : input.slice(0, split);
            const hashIndex = selector.indexOf("#");
            if (hashIndex < 0)
              throw new QueryError(
                "INVALID_ARGUMENT",
                "Use observation#JSON-pointer",
              );
            const row = this.snapshot.db
              .prepare(
                "SELECT value_json FROM observations WHERE kind=? AND object_id=? AND pointer=? AND status IN ('ok','partial')",
              )
              .get(o.kind, o.id, selector.slice(0, hashIndex));
            if (!row) return false;
            let value;
            try {
              value = pointer(
                parseJson(row.value_json),
                selector.slice(hashIndex + 1),
              );
            } catch (error) {
              if (
                error instanceof QueryError &&
                error.code === "FIELD_NOT_FOUND"
              )
                return false;
              throw error;
            }
            if (mode === "where") {
              let expected;
              try {
                expected = JSON.parse(input.slice(split + 1));
              } catch {
                throw new QueryError(
                  "INVALID_ARGUMENT",
                  "Invalid --where JSON",
                );
              }
              if (canonical(value) !== canonical(expected)) return false;
            }
          }
        const display = this.name(o, options.lang, options["name-view"]);
        if (
          options.text &&
          ![o.id, o.translation_key || "", display.text, ...nameVariants(this.snapshot.supplement, o.translation_key).filter(n => !options["name-view"] || n.view === options["name-view"]).map(n => n.text)].some((s) =>
            s.toLowerCase().includes(options.text.toLowerCase()),
          )
        )
          return false;
        for (const mode of ["property", "parameter"])
          if (options[mode]) {
            const [name, ...parts] = options[mode].split("=");
            if (!name || !parts.length)
              throw new QueryError(
                "INVALID_ARGUMENT",
                `--${mode} expects key=JSON`,
              );
            let value: any;
            try {
              value = JSON.parse(parts.join("="));
            } catch {
              throw new QueryError(
                "INVALID_ARGUMENT",
                `Invalid --${mode} JSON`,
              );
            }
            const source =
              mode === "property"
                ? o.attributes
                : this.projection({ kind: o.kind, id: o.id })?.parameters;
            if (
              !source ||
              !Object.prototype.hasOwnProperty.call(source, name) ||
              canonical(source[name]) !== canonical(value)
            )
              return false;
          }
        return true;
      })
      .map((o) => ({
        ...o,
        display_name: this.name(o, options.lang, options["name-view"]),
        match: {
          id: options.id ?? null,
          text: options.text ?? null,
          names: options.text ? nameVariants(this.snapshot.supplement, o.translation_key).filter(n =>
            (!options["name-view"] || n.view === options["name-view"]) && n.text.toLowerCase().includes(options.text.toLowerCase())) : [],
          tag: options.tag ?? null,
          mod: options.mod ?? null,
          type: options.type ?? null,
          property: options.property ?? null,
          parameter: options.parameter ?? null,
        },
      }))
      .sort((a, b) => key(a).localeCompare(key(b), "en"));
  }
  overview(): any[] {
    return [
      {
        manifest: this.snapshot.manifest,
        counts: this.snapshot.db
          .prepare(
            "SELECT kind,count(*) AS count FROM objects GROUP BY kind ORDER BY kind",
          )
          .all(),
        tags: this.snapshot.db
          .prepare(
            "SELECT registry,count(*) AS count FROM tags GROUP BY registry ORDER BY registry",
          )
          .all(),
        recipe_types: this.snapshot.db
          .prepare(
            "SELECT runtime_type,serializer,count(*) AS count FROM recipes GROUP BY runtime_type,serializer ORDER BY runtime_type,serializer",
          )
          .all(),
        diagnostics: this.snapshot.db
          .prepare(
            "SELECT phase,code,count(*) AS count FROM diagnostics GROUP BY phase,code ORDER BY phase,code",
          )
          .all(),
        projection_diagnostics: {},
        projection_index: "built on demand",
        adapters: adapterRegistry,
      },
    ];
  }
  show(options: Options): any[] {
    const input = ref(options);
    const ids = [...new Set(options.id.split(",").map((id) => id.trim()))];
    if (ids.some((id) => !id))
      throw new QueryError("INVALID_ARGUMENT", "Empty ID");
    return ids.map((id) => {
      const identity: Ref = { ...input, id };
      const object = this.allObjects({
        kind: identity.kind,
        id,
        registry: identity.kind === "tag" ? identity.registry : "",
      }).find(
        (o) =>
          key(
            o.kind === "tag"
              ? { kind: o.kind, registry: o.registry, id: o.id }
              : { kind: o.kind, id: o.id },
          ) === key(identity),
      );
      if (!object) return { ref: identity, exists: false };
      if (identity.kind === "tag")
        return {
          ref: identity,
          exists: true,
          ...object,
          sources: this.snapshot.db
            .prepare(
              "SELECT * FROM sources WHERE source_id=? OR substr(source_id,1,length(?))=? ORDER BY json_extract(details_json,'$.stack_index'),source_id",
            )
            .all(
              "tag:" + identity.registry + ":" + id,
              "tag:" + identity.registry + ":" + id + ":",
              "tag:" + identity.registry + ":" + id + ":",
            ),
          members: this.snapshot.db
            .prepare(
              "SELECT member_id FROM tag_members WHERE registry=? AND tag_id=? ORDER BY member_id",
            )
            .all(identity.registry, id)
            .map((r: any) => r.member_id),
        };
      const expressions = this.snapshot.db
        .prepare(
          "SELECT * FROM expressions WHERE kind=? AND object_id=? ORDER BY representation,pointer",
        )
        .all(identity.kind, id);
      if (options.pointer !== undefined) {
        const e = options.observation
          ? this.snapshot.db
              .prepare(
                "SELECT value_json AS body FROM observations WHERE kind=? AND object_id=? AND pointer=?",
              )
              .get(identity.kind, id, options.observation)
          : expressions.find((e: any) => e.representation === "runtime_codec");
        let body: any;
        try {
          body = JSON.parse(e?.body);
        } catch {
          throw new QueryError(
            "FIELD_NOT_FOUND",
            "No parseable runtime expression",
          );
        }
        return {
          ref: identity,
          exists: true,
          pointer: options.pointer,
          value: pointer(body, options.pointer),
        };
      }
      const bindings = this.snapshot.db
        .prepare(
          "SELECT target_kind,target_id,resolved,evidence_json FROM bindings WHERE kind=? AND source_id=? ORDER BY target_kind,target_id",
        )
        .all(identity.kind, id)
        .map((binding: any) => ({
          target: { kind: binding.target_kind, id: binding.target_id },
          resolved: !!binding.resolved,
          evidence: parseJson(binding.evidence_json),
        }));
      const projection =
        options.projection === "none" ? null : this.projection(identity);
      return {
        ref: identity,
        exists: true,
        ...object,
        display_name: this.name(object, options.lang, options["name-view"]),
        names: nameVariants(this.snapshot.supplement, object.translation_key),
        sources: this.snapshot.db
          .prepare(
            "SELECT s.* FROM sources s JOIN expressions e ON e.source_id=s.source_id WHERE e.kind=? AND e.object_id=?",
          )
          .all(identity.kind, id),
        recipe:
          identity.kind === "recipe"
            ? (this.snapshot.db
                .prepare("SELECT * FROM recipes WHERE id=?")
                .get(id) ?? null)
            : null,
        expressions,
        observations: this.snapshot.db
          .prepare(
            "SELECT * FROM observations WHERE kind=? AND object_id=? ORDER BY pointer",
          )
          .all(identity.kind, id),
        bindings,
        diagnostics: this.snapshot.db
          .prepare(
            "SELECT * FROM diagnostics WHERE kind=? AND object_id=? ORDER BY seq",
          )
          .all(identity.kind, id),
        projection_diagnostics: (this.storeValue
          ? this.storeValue.diagnostics(identity)
          : this.localDiagnostics
        ).filter((d) => d.source && key(d.source) === key(identity)),
        projection,
      };
    });
  }
  references(options: Options): any[] {
    this.requireModel();
    const identity = ref(options, true);
    const direction = options.direction ?? "in";
    const level = options.level ?? "all";
    const detail = options.detail ?? "summary";
    const identities = [
      ...new Set(identity.id.split(",").map((id) => id.trim())),
    ].map((id) => {
      if (!id)
        throw new QueryError(
          "INVALID_ARGUMENT",
          "--id requires non-empty comma-separated IDs",
        );
      return { ...identity, id } as Ref;
    });
    if (
      !["in", "out"].includes(direction) ||
      !["all", "interpreted", "display_candidate", "raw_reference"].includes(
        level,
      ) ||
      !["summary", "full", "sources"].includes(detail)
    )
      throw new QueryError(
        "INVALID_ARGUMENT",
        "Invalid references direction/level/detail",
      );
    const edges = this.edges(identities, direction as "in" | "out", level);
    if (detail === "full") return edges;
    const groups = new Map<string, any>();
    for (const e of edges) {
      const id = key(e.source);
      if (!groups.has(id))
        groups.set(id, {
          source: e.source,
          levels: [],
          roles: [],
          evidence_count: 0,
          unresolved_count: 0,
        });
      const group = groups.get(id);
      group.levels = [...new Set([...group.levels, e.level])].sort();
      group.roles = [...new Set([...group.roles, e.role])].sort();
      group.evidence_count++;
      if (!e.resolved) group.unresolved_count++;
    }
    const results = [...groups.values()].sort((a, b) =>
      key(a.source).localeCompare(key(b.source), "en"),
    );
    if (detail === "sources")
      return results.map((result) => ({
        ...result,
        details: this.show({
          kind: result.source.kind,
          id: result.source.id,
          ...(result.source.kind === "tag"
            ? { registry: result.source.registry }
            : {}),
        })[0],
      }));
    return results;
  }
  response(
    command: string,
    options: Options,
    results: any[],
    extra: any = {},
  ): Response {
    if (options.fields) {
      const fields = options.fields.split(",");
      results = results.map((row) =>
        Object.fromEntries(
          fields.map((field) => {
            let value: any = row;
            for (const part of field.split(".")) value = value?.[part];
            return [field, value ?? null];
          }),
        ),
      );
    }
    const normalized = Object.fromEntries(
      Object.entries(options).filter(
        ([k]) =>
          ![
            "cursor",
            "limit",
            "bytes",
            "export",
            "cache-dir",
            "journal",
            "workspace",
          ].includes(k),
      ),
    );
    const binding = hash(
      canonical({
        identity: this.snapshot.identity,
        before: extra.comparison?.before ?? null,
        command,
        result_identity: extra.result_identity ?? null,
        options: normalized,
      }),
    );
    let offset = 0;
    if (options.cursor) {
      try {
        const data = JSON.parse(
          Buffer.from(options.cursor, "base64url").toString("utf8"),
        );
        if (data.binding !== binding)
          throw new QueryError(
            "CURSOR_MISMATCH",
            "Cursor belongs to another snapshot/query/projection",
          );
        if (
          !Number.isSafeInteger(data.offset) ||
          data.offset < 0 ||
          data.offset > results.length
        )
          throw Error("Invalid offset");
        offset = data.offset;
      } catch (error) {
        if (error instanceof QueryError) throw error;
        throw new QueryError("INVALID_CURSOR", "Invalid cursor");
      }
    }
    const limit = numeric(options, "limit", 50, 1, 10000),
      bytes = numeric(options, "bytes", 65536, 2048, 16777216);
    // Substitutions already scope coverage to one recipe. Audit may only
    // supply name gaps, so retain the underlying domains and rule counts.
    const override: Partial<Coverage> | undefined = extra.coverage;
    const coverage = override?.domains && override.gaps && override.status && override.unexplained !== undefined
      ? override as Coverage
      : { ...this.coverage(command, options), ...override };
    const response: Response = {
      snapshot: this.snapshot.identity,
      summary: undefined,
      journal: extra.journal,
      results: [],
      pagination: { matched: results.length, returned: 0, next_cursor: null },
      ...extra,
      coverage: {
        ...coverage,
        ...(extra.discovery?.semantic_fallback ? { semantic_fallback: true, setup_hint: extra.discovery.setup_hint } : {}),
      },
      execution: { finished: true, truncated: false, limits: [], stops: [], ...extra.execution },
    };
    const updateSummary = () => {
      response.summary =
        extra.summary ?? summarize(response, "response", offset);
    };
    if (options.export) {
      response.results = results;
      response.pagination.returned = results.length;
      response.summary = summarize(response, "export");
      writeFileSync(options.export, JSON.stringify(response) + "\n", {
        flag: "wx",
      });
      const summaryOptions = { ...options };
      delete summaryOptions.export;
      delete summaryOptions.cursor;
      delete summaryOptions.fields;
      return this.response(
        command,
        summaryOptions,
        [{ export_path: options.export, count: results.length }],
        { ...extra, exported_count: results.length, summary: response.summary },
      );
    }
    const cursor = (pos: number) =>
      Buffer.from(JSON.stringify({ binding, offset: pos })).toString(
        "base64url",
      );
    let metadataLimited = false;
    function setPage(n: number, reason?: string) {
      response.results = results.slice(offset, offset + n);
      response.pagination.returned = n;
      response.pagination.next_cursor =
        offset + n < results.length ? cursor(offset + n) : null;
      response.execution.truncated =
        !!response.pagination.next_cursor || !!extra.execution?.truncated;
      response.execution.limits = [
        ...(extra.execution?.limits || []),
        ...(metadataLimited ? ["metadata_bytes"] : []),
        ...(reason ? [reason] : []),
      ];
      updateSummary();
    }
    setPage(
      Math.min(limit, results.length - offset),
      results.length - offset > limit ? "limit" : undefined,
    );
    if (Buffer.byteLength(JSON.stringify(response) + "\n") > bytes) {
      response.execution.limits.push("metadata_bytes");
      metadataLimited = true;
      response.execution.next_action =
        "Use --export <new-file> for complete metadata";
      updateSummary();
      response.coverage = {
        ...response.coverage,
        domains: response.coverage.domains.map((d: any) => ({
          domain: d.domain,
          status: d.status,
          retained: d.retained,
        })),
        gaps: [
          `See overview for ${response.coverage.gaps.length} coverage gaps`,
        ],
      };
      if (response.execution.stops.length > 1) {
        (response.execution as any).stop_count =
          response.execution.stops.length;
        response.execution.stops = response.execution.stops.slice(0, 1);
        (response.execution as any).stops_truncated = true;
        response.execution.next_action =
          "Use --export <new-file> for complete stop and coverage details";
        updateSummary();
      }
      while (
        response.results.length &&
        Buffer.byteLength(JSON.stringify(response) + "\n") > bytes
      )
        setPage(response.results.length - 1, "bytes");
      if (!response.results.length && offset < results.length)
        response.execution.next_action =
          "Use --export <new-file> for complete results, or increase --bytes";
      updateSummary();
      if (Buffer.byteLength(JSON.stringify(response) + "\n") > bytes) {
        (response.coverage as any).domain_count =
          response.coverage.domains.length;
        response.coverage.domains = [];
        response.coverage.gaps = [
          "Coverage details omitted for byte budget; use --export",
        ];
        if ((response as any).comparison) {
          const c = (response as any).comparison;
          (response as any).comparison = {
            before: { uuid: c.before.uuid, sha256: c.before.sha256 },
            after: { uuid: c.after.uuid, sha256: c.after.sha256 },
            metadata_change_count: c.metadata_changes.length,
            details_omitted: true,
          };
        }
      }
      if (Buffer.byteLength(JSON.stringify(response) + "\n") > bytes)
        throw new QueryError(
          "INVALID_ARGUMENT",
          "Response metadata exceeds budget; increase --bytes",
        );
    }
    return response;
  }
}
const allowedOptions = new Set([
  "snapshot",
  "supplement",
  "cache-dir",
  "journal",
  "kind",
  "id",
  "registry",
  "text",
  "mod",
  "tag",
  "type",
  "property",
  "parameter",
  "lang",
  "name-view",
  "checks",
  "from",
  "from-kind",
  "from-registry",
  "to",
  "to-kind",
  "to-registry",
  "recipe",
  "slot",
  "direction",
  "level",
  "detail",
  "pointer",
  "limit",
  "bytes",
  "cursor",
  "export",
  "facet",
  "operation",
  "left",
  "right",
  "policy",
  "max-depth",
  "max-paths",
  "max-nodes",
  "max-fanout",
  "time-ms",
  "before",
  "after",
  "component",
  "has",
  "where",
  "fields",
  "observation",
  "projection",
  "workspace",
  "input",
  "semantic-config", "retrieval", "profile", "candidate-limit", "max-pairs", "rerank-backend", "embedding-backend",
]);
const numericOptions = new Set([
  "candidate-limit", "max-pairs",
  "max-paths",
  "slot",
  "limit",
  "bytes",
  "max-depth",
  "max-nodes",
  "max-fanout",
  "time-ms",
]);
const batchContextOptions = new Set([
  "semantic-config",
  "snapshot",
  "supplement",
  "workspace",
  "journal",
  "cache-dir",
  "export",
  "input",
]);
function validateOptions(options: Options): void {
  for (const name of Object.keys(options))
    if (!allowedOptions.has(name))
      throw new QueryError("INVALID_ARGUMENT", `Unknown option --${name}`);
}
function batchError(index: number, command: unknown, error: any): QueryError {
  const label = typeof command === "string" ? ` (${command})` : "";
  return new QueryError(
    error instanceof QueryError ? error.code : "IO_ERROR",
    `Batch request ${index + 1}${label}: ${error.message}`,
    error.inference,
  );
}
function parseBatchRequest(
  request: any,
  index: number,
): { command: string; options: Options } {
  try {
    if (!request || typeof request !== "object" || Array.isArray(request))
      throw new QueryError(
        "INVALID_ARGUMENT",
        'Expected an object with "command" and optional "options"',
      );
    if (typeof request.command !== "string" || !request.command.trim())
      throw new QueryError(
        "INVALID_ARGUMENT",
        "command must be a non-empty string",
      );
    if (["batch", "use", "diff"].includes(request.command))
      throw new QueryError(
        "INVALID_ARGUMENT",
        `Command ${request.command} must run separately, outside a batch`,
      );
    if (
      request.options !== undefined &&
      (!request.options ||
        typeof request.options !== "object" ||
        Array.isArray(request.options))
    )
      throw new QueryError(
        "INVALID_ARGUMENT",
        'options must be an object, for example {"kind":"item","limit":20}',
      );
    const options: Options = {};
    for (const [name, value] of Object.entries(request.options ?? {})) {
      if (batchContextOptions.has(name))
        throw new QueryError(
          "INVALID_ARGUMENT",
          `options.${name} is shared by the batch; move --${name} to the outer batch command`,
        );
      if (["before", "after"].includes(name))
        throw new QueryError(
          "INVALID_ARGUMENT",
          `options.${name} belongs to a standalone diff command`,
        );
      if (!allowedOptions.has(name))
        throw new QueryError(
          "INVALID_ARGUMENT",
          `Unknown option options.${name} (--${name})`,
        );
      if (typeof value === "string") options[name] = value;
      else if (
        numericOptions.has(name) &&
        typeof value === "number" &&
        Number.isFinite(value)
      )
        options[name] = String(value);
      else {
        const actual =
          value === null
            ? "null"
            : Array.isArray(value)
              ? "array"
              : typeof value;
        const expected = numericOptions.has(name)
          ? "a number or numeric string"
          : "a string";
        throw new QueryError(
          "INVALID_ARGUMENT",
          `options.${name} expects ${expected}; received ${actual}`,
        );
      }
    }
    return { command: request.command, options };
  } catch (error) {
    throw batchError(index, request?.command, error);
  }
}
export function parseArgs(args: string[]): {
  command: string;
  options: Options;
} {
  const options: Options = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const name = args[i].slice(2);
      if (
        !args[i + 1] ||
        args[i + 1].startsWith("--") ||
        options[name] !== undefined
      )
        throw new QueryError("INVALID_ARGUMENT", `Missing/duplicate --${name}`);
      options[name] = args[++i];
    } else positional.push(args[i]);
  }
  if (positional.length !== 1)
    throw new QueryError(
      "INVALID_ARGUMENT",
      "Expected one command; use --help to list commands",
    );
  validateOptions(options);
  return { command: positional[0], options };
}
export function execute(
  query: Query,
  command: string,
  options: Options,
  context: {
    journal?: JournalRef;
    measure?: boolean;
  } = {},
): Response {
  const started = performance.now();
  query.beginScope();
  let results: any[];
  let extra: any = {};
  if (["audit", "path", "substitutes"].includes(command) &&
      !["default", "effective"].includes(options["name-view"] ?? "effective"))
    throw new QueryError("INVALID_ARGUMENT", "--name-view must be default or effective");
  if (command === "overview") results = query.overview();
  else if (command === "find") {
    results = query.filtered(options);
    extra = lookup(query, options);
  } else if (command === "show") results = query.show(options);
  else if (command === "inspect") results = inspect(query, options);
  else if (command === "sources" || command === "uses")
    results = related(query, options, command);
  else if (command === "compare") results = compare(query, options);
  else if (["similar", "duplicates", "semantic-index"].includes(command)) {
    const analysis = discover(query, options, command as any);
    results = analysis.results; extra = analysis.extra;
  } else if (command === "tree") ({ results, extra } = tree(query, options));
  else if (command === "audit") ({ results, extra } = audit(query, options));
  else if (command === "path") ({ results, extra } = path(query, options));
  else if (command === "substitutes") ({ results, extra } = substitutes(query, options));
  else if (command === "references") results = query.references(options);
  else if (command === "facets") results = facets(query, options);
  else if (command === "set") results = setOperation(query, options);
  else if (command === "trace") {
    const traversal = trace(query, options);
    results = traversal.results;
    extra = { execution: traversal.execution };
  } else if (command === "diff") {
    const before = new Snapshot(options.before);
    try {
      const compared = diff(
        new Query(before, options["cache-dir"]),
        query,
        options,
      );
      results =
        options.detail === "summary"
          ? summarizeDiff(compared.results)
          : compared.results;
      extra = { comparison: compared.comparison };
    } finally {
      before.close();
    }
  } else throw new QueryError("INVALID_ARGUMENT", `Unknown command ${command}`);
  const { measure, ...responseContext } = context;
  return query.response(command, options, results, { ...extra, ...responseContext,
    ...(measure ? { timing: { elapsed_ms: performance.now() - started } } : {}) });
}
export function runQuery(
  args: string[],
  context: {
    journal?: JournalRef;
  } = {},
): Response {
  let snapshot: Snapshot | undefined;
  try {
    if (args.length === 1 && args[0] === "--help") {
      const response: Response = {
        snapshot: null,
        summary: undefined,
        ...context,
        results: [
          {
            usage:
              "agent-query use --snapshot <snapshot.sqlite|publication.json|latest.json|directory>; agent-query <command> [--key value]",
            commands: [
              "use",
              "overview",
              "find",
              "show",
              "inspect",
              "sources",
              "uses",
              "compare",
              "references",
              "facets",
              "set",
              "trace", "tree", "similar", "duplicates", "semantic-index",
              "audit", "path", "substitutes",
              "batch",
              "diff --before <A> --after <B>",
            ],
            examples: [
              "audit --checks missing_references,empty_tags --mod <namespace>",
              "path --from <item-id> --to <item-id> --max-paths 5",
              "substitutes --recipe <recipe-id> --slot 0",
            ],
            defaults: {
              limit: 50,
              bytes: 65536,
              direction: "in",
              journal:
                "Workspace .modpack-rag/queries, otherwise OS temporary directory/modpack-rag-queries; override with --journal <directory>",
              trace: {
                policy: "production-impact",
                depth: 4,
                nodes: 1000,
                fanout: 100,
                time_ms: 1000,
              },
              path: {
                from_kind: "item",
                to_kind: "item",
                depth: 8,
                paths: 5,
                nodes: 1000,
                fanout: 100,
                time_ms: 5000,
              },
            },
            contract: "docs/query-contract.md",
          },
        ],
        pagination: { matched: 1, returned: 1, next_cursor: null },
        coverage: {
          status: "unavailable",
          domains: [],
          unexplained: 0,
          gaps: [],
        },
        execution: { finished: true, truncated: false, limits: [], stops: [] },
      };
      response.summary = summarize(response);
      return response;
    }
    const parsed = parseArgs(args);
    const command = parsed.command;
    let options = parsed.options;
    if (command === "diff" && (!options.before || !options.after))
      throw new QueryError(
        "INVALID_ARGUMENT",
        "diff requires --before and --after",
      );
    if (command === "use") {
      snapshot = bindWorkspace(options);
      const q = new Query(snapshot);
      return q.response(
        "use",
        options,
        [
          {
            workspace: options.workspace ?? process.cwd(),
            snapshot_path: snapshot.file,
            uuid: snapshot.identity.uuid,
          },
        ],
        context,
      );
    }
    if (command !== "diff") options = resolveContext(options);
    snapshot = new Snapshot(
      command === "diff" ? options.after : options.snapshot,
      options.supplement,
    );
    if (
      options.__snapshot_sha256 &&
      snapshot.identity.sha256 !== options.__snapshot_sha256
    )
      throw new QueryError(
        "HASH_MISMATCH",
        "Bound snapshot changed; select a new snapshot with use",
      );
    const query = new Query(snapshot, options["cache-dir"]);
    if (command === "batch") {
      if (!options.input)
        throw new QueryError(
          "INVALID_ARGUMENT",
          "batch requires --input <JSON-file>",
        );
      const body = readFileSync(options.input, "utf8");
      let requests: unknown;
      try {
        requests = JSON.parse(body);
      } catch (error: any) {
        throw new QueryError(
          "INVALID_ARGUMENT",
          `Invalid batch JSON in ${options.input}: ${error.message}`,
        );
      }
      if (!Array.isArray(requests) || requests.length > 1000)
        throw new QueryError(
          "INVALID_ARGUMENT",
          "Batch input must be an array of at most 1000 requests",
        );
      const parsed = requests.map(parseBatchRequest);
      const results = parsed.map((request, index) => {
        try {
          const response = execute(query, request.command, {
            ...(options.lang ? { lang: options.lang } : {}),
            ...(options["name-view"] ? { "name-view": options["name-view"] } : {}),
            ...(options.workspace ? { workspace: options.workspace } : {}),
            ...(options["semantic-config"] ? { "semantic-config": options["semantic-config"] } : {}),
            ...(options["rerank-backend"] ? { "rerank-backend": options["rerank-backend"] } : {}),
            ...(options["embedding-backend"] ? { "embedding-backend": options["embedding-backend"] } : {}),
            ...(options["cache-dir"] ? { "cache-dir": options["cache-dir"] } : {}),
            ...request.options,
            snapshot: query.snapshot.file,
          }, { measure: true });
          return response;
        } catch (error) {
          throw batchError(index, request.command, error);
        }
      });
      return query.response("batch", options, results, {
        ...context,
        execution: {
          finished: true,
          truncated: results.some((r: Response) => r.execution.truncated),
          limits: [],
          stops: results.flatMap((r: Response, i: number) =>
            r.execution.truncated
              ? [{ request: i, reason: "request_truncated" }]
              : [],
          ),
        },
      });
    }
    return execute(query, command, options, context);
  } catch (error: any) {
    const response: Response = {
      snapshot: snapshot?.identity ?? null,
      ...context,
      results: [],
      pagination: { matched: null, returned: 0, next_cursor: null },
      coverage: {
        status: "unavailable",
        domains: [],
        unexplained: 0,
        gaps: ["Query failed"],
      },
      execution: { finished: true, truncated: false, limits: [], stops: [] },
      error: {
        code: error instanceof QueryError ? error.code : "IO_ERROR",
        message: error.message,
      },
      ...(error.inference ? { inference: error.inference } : {}),
    };
    response.summary = summarize(response);
    return response;
  } finally {
    snapshot?.close();
  }
}
