package io.github.aeroseira.modpack_rag.db;

import java.util.List;

/** Authoritative v1 fact schema. Legacy Schema is retained only for schema-3 regression. */
public final class SnapshotSchema {
    public static final String FORMAT = "modpack-rag.snapshot";
    public static final int VERSION = 1;

    private SnapshotSchema() {}

    public static String description(String table) {
        String detail =
                switch (table) {
                    case "manifest" ->
                            "key/value TEXT; format/version, UUID, session, ISO capture interval,"
                                + " environment, enabled_packs JSON and observable resource"
                                + " generation; no database self-hash";
                    case "data_dictionary" ->
                            "table_name primary key; self-contained table semantics; column"
                                + " definitions also in sqlite_master";
                    case "mods" ->
                            "modid primary key; exact loaded version and display name; namespace is"
                                + " not proof of modification ownership";
                    case "capabilities" ->
                            "domain primary key; inventory_known boolean;"
                                + " attempted/retained/failed/partial counts; failed identities"
                                + " retained; unknown inventory has no completeness denominator;"
                                + " details_json declares scope";
                    case "objects" ->
                            "(kind,id) primary key; independent"
                                + " item/block/fluid/entity/recipe/loot_table/loot_modifier/data_map"
                                + " and worldgen registry inventories; worldgen kind is registry"
                                + " path without worldgen/ prefix, attributes.registry is the full"
                                + " registry ID; status, nullable translation_key, namespace and"
                                + " attributes_json; failures retain ID";
                    case "tags" ->
                            "(registry,id) primary key; members_known boolean; an existing empty"
                                + " tag has known membership and no member rows; missing tag has no"
                                + " inventory row";
                    case "tag_members" ->
                            "(registry,tag_id,member_id) primary key; final runtime members, not"
                                + " nested resource definitions; internal foreign key to tags";
                    case "recipes" ->
                            "id primary key and object identity; runtime_type and serializer are"
                                + " distinct; encoding_status independent of input/output"
                                + " interpretation; nullable grid width/height and group";
                    case "sources" ->
                            "source_id primary key; acquisition kind/path/pack_id/body_sha256;"
                                + " relationship declares runtime correspondence, unverified unless"
                                + " separately proven; details_json contains tag resource body and"
                                + " stack_index; other resource bodies live in expressions";
                    case "expressions" ->
                            "(kind,object_id,representation,pointer) primary key; runtime_codec is"
                                + " re-encoded runtime expression, resource_text is original"
                                + " resource; acquisition API/status/body/source_id; partial and"
                                + " failed bodies retained without inventing values";
                    case "observations" ->
                            "(kind,object_id,pointer) primary key; direct API observation with"
                                + " status and nullable value_json; display inputs/results are"
                                + " candidates, not semantic relations; counts preserve"
                                + " zero/negative";
                    case "bindings" ->
                            "(kind,source_id,target_kind,target_id) primary key; observed"
                                + " block/entity loot key, resolved boolean and evidence_json;"
                                + " absent external targets retained";
                    case "diagnostics" ->
                            "seq snapshot-local key; typed object, phase/status, JSON pointer, code"
                                + " and message; diagnostics and game text are untrusted data";
                    default -> throw new IllegalArgumentException(table);
                };
        return detail
                + "; status ok/partial/failed/unavailable is scoped to the stated acquisition; SQL"
                + " NULL means unknown, not zero or empty";
    }

    public static List<String> ddl() {
        return List.of(
                "CREATE TABLE manifest (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
                "CREATE TABLE data_dictionary (table_name TEXT PRIMARY KEY, description TEXT NOT"
                    + " NULL)",
                "CREATE TABLE mods (modid TEXT PRIMARY KEY, version TEXT NOT NULL, name TEXT NOT"
                    + " NULL)",
                "CREATE TABLE capabilities (domain TEXT PRIMARY KEY, status TEXT NOT NULL"
                    + " CHECK(status IN ('ok','partial','failed','unavailable')), inventory_known"
                    + " INTEGER NOT NULL CHECK(inventory_known IN (0,1)), attempted INTEGER NOT"
                    + " NULL, retained INTEGER NOT NULL, failed INTEGER NOT NULL, partial INTEGER"
                    + " NOT NULL, details_json TEXT NOT NULL)",
                "CREATE TABLE objects (kind TEXT NOT NULL, id TEXT NOT NULL, namespace TEXT NOT"
                    + " NULL, translation_key TEXT, status TEXT NOT NULL CHECK(status IN"
                    + " ('ok','partial','failed','unavailable')), attributes_json TEXT NOT NULL,"
                    + " PRIMARY KEY(kind,id))",
                "CREATE TABLE tags (registry TEXT NOT NULL, id TEXT NOT NULL, status TEXT NOT NULL"
                    + " CHECK(status IN ('ok','partial','failed','unavailable')), members_known"
                    + " INTEGER NOT NULL CHECK(members_known IN (0,1)), PRIMARY KEY(registry,id))",
                "CREATE TABLE tag_members (registry TEXT NOT NULL, tag_id TEXT NOT NULL, member_id"
                    + " TEXT NOT NULL, PRIMARY KEY(registry,tag_id,member_id), FOREIGN"
                    + " KEY(registry,tag_id) REFERENCES tags(registry,id))",
                "CREATE TABLE recipes (id TEXT PRIMARY KEY, runtime_type TEXT, serializer TEXT,"
                    + " encoding_status TEXT NOT NULL CHECK(encoding_status IN"
                    + " ('ok','partial','failed','unavailable')), width INTEGER, height INTEGER,"
                    + " group_name TEXT)",
                "CREATE TABLE sources (source_id TEXT PRIMARY KEY, kind TEXT NOT NULL, path TEXT,"
                    + " pack_id TEXT, body_sha256 TEXT, relationship TEXT NOT NULL, details_json"
                    + " TEXT NOT NULL)",
                "CREATE TABLE expressions (kind TEXT NOT NULL, object_id TEXT NOT NULL,"
                    + " representation TEXT NOT NULL, pointer TEXT NOT NULL, acquisition TEXT NOT"
                    + " NULL, status TEXT NOT NULL CHECK(status IN"
                    + " ('ok','partial','failed','unavailable')), body TEXT, source_id TEXT,"
                    + " PRIMARY KEY(kind,object_id,representation,pointer), FOREIGN"
                    + " KEY(kind,object_id) REFERENCES objects(kind,id), FOREIGN KEY(source_id)"
                    + " REFERENCES sources(source_id))",
                "CREATE TABLE observations (kind TEXT NOT NULL, object_id TEXT NOT NULL, pointer"
                    + " TEXT NOT NULL, api TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN"
                    + " ('ok','partial','failed','unavailable')), value_json TEXT, PRIMARY"
                    + " KEY(kind,object_id,pointer), FOREIGN KEY(kind,object_id) REFERENCES"
                    + " objects(kind,id))",
                "CREATE TABLE bindings (kind TEXT NOT NULL, source_id TEXT NOT NULL, target_kind"
                    + " TEXT NOT NULL, target_id TEXT NOT NULL, resolved INTEGER NOT NULL"
                    + " CHECK(resolved IN (0,1)), evidence_json TEXT NOT NULL, PRIMARY"
                    + " KEY(kind,source_id,target_kind,target_id))",
                "CREATE TABLE diagnostics (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, object_id"
                    + " TEXT NOT NULL, phase TEXT NOT NULL, status TEXT NOT NULL, pointer TEXT NOT"
                    + " NULL, code TEXT NOT NULL, message TEXT NOT NULL)",
                "CREATE INDEX expressions_object ON expressions(kind,object_id)",
                "CREATE INDEX diagnostics_object ON diagnostics(kind,object_id)",
                "CREATE INDEX members_member ON tag_members(registry,member_id)");
    }
}
