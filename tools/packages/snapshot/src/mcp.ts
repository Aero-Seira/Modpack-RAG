import { once } from "node:events";
import { createInterface } from "node:readline";
import { runLoggedQuery } from "./journal";
import { parseArgs, type Options } from "./query";

const versions = ["2025-06-18", "2025-03-26", "2024-11-05"];
const serverInfo = { name: "modpack-rag", version: "1.3.0" };

// Values beginning with "--" are flags to both parseArgs and the journal.
const text = { type: "string", minLength: 1, pattern: "^(?!--)" } as const;
const choice = (...values: string[]) => ({ ...text, enum: values });
const integer = (minimum: number, maximum: number) =>
  ({ type: "integer", minimum, maximum } as const);
const csv = (minItems: number, description: string) => ({
  description,
  anyOf: [text, { type: "array", minItems, items: text }],
} as const);
type Property = (typeof text & { enum?: string[]; description?: string })
  | ReturnType<typeof integer> | ReturnType<typeof csv>;
type Properties = Record<string, Property>;

const context = {
  workspace: text, snapshot: text, supplement: text, cache_dir: text, journal: text,
  semantic_config: { ...text, description: "Path to a trusted semantic API configuration." },
};
const language = { lang: text, name_view: choice("default", "effective") };
const fields = { ...text, description: "Comma-separated result field paths, e.g. id,display_name.text." };
const page = {
  limit: integer(1, 10000), bytes: integer(2048, 16777216), cursor: text,
  export: { ...text, description: "Write all computed results to a new file at this path." },
  fields,
};
const scope = { mod: text, tag: text, component: text };
const filters = { ...scope, kind: text, type: text, text };
const detail = choice("summary", "full");
const target = { kind: text, id: text, detail, ...language };
const traversal = {
  max_nodes: integer(1, 100000), max_fanout: integer(1, 100000), time_ms: integer(0, 60000),
};

function tool(command: string, description: string, properties: Properties, required: string[] = []) {
  const name = command === "use" ? "modpack_bind_snapshot" : "modpack_" + command;
  const inputs: Properties = { ...context, ...properties };
  return {
    command,
    definition: {
      name, description,
      inputSchema: { type: "object", properties: inputs, required, additionalProperties: false },
      annotations: { readOnlyHint: command !== "use", openWorldHint: command === "similar" },
    },
  };
}

const tools = [
  tool("use", "Bind a snapshot or publication to the workspace for subsequent queries.", {}, ["snapshot"]),
  tool("overview", "Summarize the snapshot environment, inventories, diagnostics and coverage.", {}),
  tool("find", "Filter objects by ID, name, tags, observations or key=JSON properties and parameters.", {
    ...filters, id: text, registry: text, has: text, where: text, property: text, parameter: text,
    ...language, ...page,
  }),
  tool("show", "Read facts and projections for one or more comma-separated IDs. Set projection to none for facts only.", {
    kind: text, id: text, registry: text, observation: text, pointer: text, projection: text,
    ...language, ...page,
  }, ["kind", "id"]),
  tool("inspect", "Inspect an object, its tags and a preview of sources and uses.", { ...target, fields }, ["id"]),
  tool("sources", "List rules that produce or drop an object, with evidence.", { ...target, ...page }, ["id"]),
  tool("uses", "List rules that use an object as input, catalyst or container.", { ...target, ...page }, ["id"]),
  tool("similar", "Find related items by either id or text. Auto retrieval may use a configured API.", {
    id: text, text, retrieval: choice("auto", "hybrid", "lexical", "structural"),
    profile: choice("balanced", "name", "function", "properties"), candidate_limit: integer(1, 10000),
    ...scope, ...language, ...page,
  }),
  tool("compare", "Compare object attributes, shared uses and item slot evidence.", {
    ids: csv(2, "At least two distinct IDs as an array or comma-separated string."),
    kind: text, detail, ...language, fields,
  }, ["ids"]),
  tool("duplicates", "Find item pairs sharing verified slots or meaningful default components.", {
    ...scope, max_pairs: integer(1, 1000000), ...language, ...page,
  }),
  tool("tree", "Trace upstream dependencies or downstream uses, including cycles and traversal limits.", {
    id: text, kind: text, direction: choice("upstream", "downstream"), max_depth: integer(0, 100),
    ...traversal, ...language, ...page,
  }, ["id"]),
  tool("path", "Find downstream paths between two objects. Supply the registry for each tag endpoint.", {
    from: text, from_kind: text, from_registry: text, to: text, to_kind: text, to_registry: text,
    max_depth: integer(0, 32), max_paths: integer(1, 50), ...traversal, ...language, ...page,
  }, ["from", "to"]),
  tool("substitutes", "List candidates and matching conditions for recipe inputs, optionally by zero-based slot.", {
    recipe: text, slot: integer(0, Number.MAX_SAFE_INTEGER), ...language, ...page,
  }, ["recipe"]),
  tool("audit", "Check the snapshot for data quality and coverage issues. Runs all checks by default.", {
    checks: csv(1, "Choose missing_references, empty_tags, duplicate_names, capture_diagnostics, dangling_bindings or unverified_adapters."),
    mod: text, ...language, ...page,
  }),
  tool("diff", "Compare two snapshot paths by layer or summarize changes per object.", {
    before: text, after: text, kind: text, id: text, detail, ...page,
  }, ["before", "after"]),
  tool("references", "Look up incoming or outgoing references by evidence level.", {
    kind: text, id: text, registry: text, direction: choice("in", "out"),
    level: choice("all", "interpreted", "display_candidate", "raw_reference"),
    detail: choice("summary", "full", "sources"), ...page,
  }, ["kind", "id"]),
  tool("facets", "Count matching objects by mod, tag or type.", {
    facet: choice("mod", "tag", "type"), ...filters, ...page,
  }, ["facet"]),
];

type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

class InvalidParams extends Error {}

function validString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !value.startsWith("--");
}

function argument(name: string, schema: Property, value: unknown): string {
  if ("anyOf" in schema) {
    if (validString(value)) return value;
    if (Array.isArray(value) && value.length >= schema.anyOf[1].minItems && value.every(validString))
      return value.join(",");
  } else if (schema.type === "integer") {
    if (typeof value === "number" && Number.isSafeInteger(value) &&
        value >= schema.minimum && value <= schema.maximum) return String(value);
  } else if (validString(value) && (!schema.enum || schema.enum.includes(value))) {
    return value;
  }
  throw new InvalidParams("Invalid argument: " + name);
}

function startupDefaults(argv: string[]): Options {
  const { options } = parseArgs(["mcp", ...argv]);
  const supported: Properties = { ...context, ...language };
  const defaults: Options = {};
  for (const [flag, value] of Object.entries(options)) {
    const name = flag.replaceAll("-", "_");
    if (!Object.hasOwn(supported, name)) throw Error("Unsupported startup option --" + flag);
    defaults[name] = argument(name, supported[name], value);
  }
  return defaults;
}

function call(params: JsonObject, defaults: Options) {
  const selected = tools.find(({ definition }) => definition.name === params.name);
  if (!selected) throw new InvalidParams("Unknown tool");
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!object(args)) throw new InvalidParams("Expected an arguments object");
  const { required, properties } = selected.definition.inputSchema;
  for (const key of Object.keys(args))
    if (!Object.hasOwn(properties, key)) throw new InvalidParams("Unknown argument: " + key);
  for (const key of required)
    if (!Object.hasOwn(args, key)) throw new InvalidParams("Missing argument: " + key);

  // Emit flags only from the tool schema, exactly once per option.
  const argv = [selected.command];
  for (const [key, schema] of Object.entries(properties)) {
    const value = Object.hasOwn(args, key) ? argument(key, schema, args[key]) : defaults[key];
    if (value !== undefined) argv.push(key === "ids" ? "--id" : "--" + key.replaceAll("_", "-"), value);
  }
  const result = runLoggedQuery(argv);
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
    isError: Boolean(result.error),
  };
}

function dispatch(method: string, params: JsonObject, defaults: Options) {
  switch (method) {
    case "initialize": {
      const version = params.protocolVersion;
      if (version !== undefined && typeof version !== "string") throw new InvalidParams("Invalid protocolVersion");
      const protocolVersion = version && versions.includes(version) ? version : "2025-03-26";
      return { protocolVersion, capabilities: { tools: {} }, serverInfo };
    }
    case "ping": return {};
    case "tools/list": return { tools: tools.map(tool => tool.definition) };
    case "tools/call": return call(params, defaults);
  }
}

function failure(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function handle(line: string, defaults: Options) {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    return failure(null, -32700, "Parse error");
  }
  if (!object(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string")
    return failure(null, -32600, "Invalid Request");
  if (!Object.hasOwn(request, "id")) return; // Notifications never execute tools.
  const { id, method, params = {} } = request;
  if (id !== null && typeof id !== "string" && !Number.isFinite(id))
    return failure(null, -32600, "Invalid Request");
  if (!object(params)) return failure(id, -32602, "Expected a params object");
  try {
    const result = dispatch(method, params, defaults);
    if (result === undefined) return failure(id, -32601, "Method not found");
    return { jsonrpc: "2.0", id, result };
  } catch (error) {
    if (error instanceof InvalidParams) return failure(id, -32602, error.message);
    console.error(error);
    return failure(id, -32603, "Internal error");
  }
}

export async function serve(argv: string[]): Promise<void> {
  const defaults = startupDefaults(argv);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  for await (const line of input) {
    const response = handle(line, defaults);
    if (response && !process.stdout.write(JSON.stringify(response) + "\n"))
      await once(process.stdout, "drain");
  }
}
