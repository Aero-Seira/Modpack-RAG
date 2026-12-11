export type Status = "ok" | "partial" | "failed" | "unavailable";
export const WORLDGEN_REGISTRIES = {
  biome: "minecraft:worldgen/biome",
  configured_carver: "minecraft:worldgen/configured_carver",
  configured_feature: "minecraft:worldgen/configured_feature",
  placed_feature: "minecraft:worldgen/placed_feature",
  structure: "minecraft:worldgen/structure",
  structure_set: "minecraft:worldgen/structure_set",
  processor_list: "minecraft:worldgen/processor_list",
  template_pool: "minecraft:worldgen/template_pool",
  noise_settings: "minecraft:worldgen/noise_settings",
  noise: "minecraft:worldgen/noise",
  density_function: "minecraft:worldgen/density_function",
  world_preset: "minecraft:worldgen/world_preset",
  flat_level_generator_preset: "minecraft:worldgen/flat_level_generator_preset",
  multi_noise_biome_source_parameter_list:
    "minecraft:worldgen/multi_noise_biome_source_parameter_list",
  dimension_type: "minecraft:dimension_type",
  dimension: "minecraft:dimension",
  biome_modifier: "neoforge:biome_modifier",
  structure_modifier: "neoforge:structure_modifier",
} as const;
export type WorldgenKind = keyof typeof WORLDGEN_REGISTRIES;
export type Kind =
  | "item"
  | "block"
  | "fluid"
  | "entity"
  | "recipe"
  | "loot_table"
  | "loot_modifier"
  | "data_map"
  | WorldgenKind;
export const OBJECT_KINDS: readonly Kind[] = [
  "item",
  "block",
  "fluid",
  "entity",
  "recipe",
  "loot_table",
  "loot_modifier",
  "data_map",
  ...(Object.keys(WORLDGEN_REGISTRIES) as WorldgenKind[]),
];
export const KIND_REGISTRIES: Partial<Record<Kind, string>> = {
  item: "minecraft:item",
  block: "minecraft:block",
  fluid: "minecraft:fluid",
  entity: "minecraft:entity_type",
  ...WORLDGEN_REGISTRIES,
};
export type Ref =
  | {
      kind: Kind | "reference";
      id: string;
    }
  | {
      kind: "tag";
      registry: string;
      id: string;
    };
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | {
      [key: string]: Json;
    };
export interface FactObject {
  kind: Kind;
  id: string;
  namespace: string;
  translation_key: string | null;
  status: Status;
  attributes: Record<string, Json>;
}
export interface Evidence {
  source: Ref;
  target: Ref;
  level: "interpreted" | "display_candidate" | "raw_reference";
  role: string;
  slot: number | null;
  branch: string;
  pointer: string;
  api?: string;
  representation?: string;
  source_id?: string | null;
  reference_type?: "tag" | "id";
  count: number | null;
  unit: string | null;
  conditions: Json[];
  functions: Json[];
  via: Ref[];
  path?: {
    object: Ref;
    pointer: string;
  }[];
  resolved: boolean;
  adapter: string;
}
export interface Projection {
  adapter_version_status?: "verified" | "unverified_mod_version";
  unverified_mod_versions?: { mod_id: string; installed: string; verified: string }[];
  source: Ref;
  adapter: string;
  input_status: Status;
  output_status: Status;
  parameter_status: Status;
  inputs: Json[];
  outputs: Json[];
  parameters: Record<string, Json>;
  unknown: {
    pointer: string;
    reason: string;
    expression: Json;
  }[];
  evidence: Evidence[];
}
export interface Adapter {
  id: string;
  serializers: readonly string[];
  minecraft: readonly string[];
  modVersions: Record<string, string>;
  fields: readonly string[];
  project: (input: {
    object: FactObject;
    expression: Json;
    recipe: Record<string, any>;
  }) => Projection;
}
export interface SnapshotIdentity {
  uuid: string;
  sha256: string;
  format: string;
  version: number;
  projection_version: string;
  index_version: string;
  supplement_sha256: string | null;
  current_game_state: "not_checked";
}
export interface Coverage {
  semantic_fallback?: boolean;
  setup_hint?: string;
  status: Status;
  domains: Record<string, any>[];
  unexplained: number;
  gaps: string[];
}
export interface ResultSummary {
  scope: "response" | "export";
  result_status: "complete" | "truncated" | "page" | "error";
  matched: number | null;
  returned: number;
  offset: number;
  semantic_status: Status;
  current_game_state: "not_checked" | null;
  next_action: string | null;
}
export interface JournalRef {
  entry_id: string;
  index_path: string;
  response_path: string;
}
export interface Response {
  inference?: any;
  timing?: { elapsed_ms: number };
  snapshot: SnapshotIdentity | null;
  summary?: ResultSummary;
  journal?: JournalRef;
  results: any[];
  pagination: {
    matched: number | null;
    returned: number;
    next_cursor: string | null;
  };
  coverage: Coverage;
  execution: {
    finished: boolean;
    truncated: boolean;
    limits: string[];
    stops: any[];
    next_action?: string;
  };
  error?: {
    code: string;
    message: string;
  };
}
