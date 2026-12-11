package io.github.aeroseira.modpack_rag.export;

import com.google.gson.*;

import io.github.aeroseira.modpack_rag.db.SnapshotDatabase;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

/** Detached trees/values and exclusively owned input streams; no Minecraft API calls. */
public final class CapturedBatch implements AutoCloseable {
    static final Gson JSON = new GsonBuilder().disableHtmlEscaping().serializeNulls().create();

    record JsonValue(Object value) {}

    public record Row(String table, Object[] values) {}

    public record ResourceRead(
            InputStream input,
            String kind,
            String id,
            String registry,
            String path,
            String pack,
            int diagnostic,
            int stackIndex)
            implements AutoCloseable {
        public ResourceRead(
                InputStream input,
                String kind,
                String id,
                String registry,
                String path,
                String pack,
                int diagnostic) {
            this(input, kind, id, registry, path, pack, diagnostic, 0);
        }

        public void close() throws IOException {
            input.close();
        }
    }

    final List<Row> rows;
    final List<ResourceRead> resources;
    final boolean last;

    CapturedBatch(List<Row> rows, List<ResourceRead> resources, boolean last) {
        this.rows = List.copyOf(rows);
        this.resources = List.copyOf(resources);
        this.last = last;
    }

    static Object json(Object value) {
        return new JsonValue(freeze(value));
    }

    private static Object freeze(Object value) {
        if (value instanceof JsonElement json) {
            if (json.isJsonNull()) return JsonNull.INSTANCE;
            if (json.isJsonObject()) {
                JsonObject copy = new JsonObject();
                json.getAsJsonObject()
                        .entrySet()
                        .forEach(e -> copy.add(e.getKey(), (JsonElement) freeze(e.getValue())));
                return copy;
            }
            if (json.isJsonArray()) {
                JsonArray copy = new JsonArray();
                json.getAsJsonArray().forEach(v -> copy.add((JsonElement) freeze(v)));
                return copy;
            }
            JsonPrimitive primitive = json.getAsJsonPrimitive();
            if (primitive.isBoolean()) return new JsonPrimitive(primitive.getAsBoolean());
            if (primitive.isString()) return new JsonPrimitive(primitive.getAsString());
            return new JsonPrimitive((Number) freeze(primitive.getAsNumber()));
        }
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> copy = new LinkedHashMap<>();
            map.forEach((k, v) -> copy.put((String) k, freeze(v)));
            return Collections.unmodifiableMap(copy);
        }
        if (value instanceof Collection<?> list) {
            List<Object> copy = new ArrayList<>();
            for (Object v : list) copy.add(freeze(v));
            return Collections.unmodifiableList(copy);
        }
        if (value instanceof Number number) {
            if ((number instanceof Double || number instanceof Float)
                    && !Double.isFinite(number.doubleValue()))
                throw new IllegalArgumentException("Non-finite JSON number");
            if (number instanceof Integer
                    || number instanceof Long
                    || number instanceof Short
                    || number instanceof Byte
                    || number instanceof Float
                    || number instanceof Double
                    || number instanceof java.math.BigInteger
                    || number instanceof java.math.BigDecimal) return number;
            return new java.math.BigDecimal(number.toString());
        }
        if (value == null || value instanceof String || value instanceof Boolean) return value;
        throw new IllegalArgumentException("Non-detached JSON value: " + value.getClass());
    }

    public static final class Metrics {
        long jsonNanos, resourceIoNanos, resourceHashNanos, batches, resourcesRead, rowsWritten;
        final Set<String> resourceFailures = new HashSet<>();

        public Map<String, Object> values() {
            return Map.of(
                    "json_ms",
                    jsonNanos / 1e6,
                    "resource_io_ms",
                    resourceIoNanos / 1e6,
                    "resource_hash_ms",
                    resourceHashNanos / 1e6,
                    "consumed_batches",
                    batches,
                    "resource_reads",
                    resourcesRead,
                    "resource_read_failures",
                    resourceFailures.size(),
                    "written_rows",
                    rowsWritten);
        }
    }

    private static void write(SnapshotDatabase db, Metrics metrics, String table, Object... values)
            throws Exception {
        for (int i = 0; i < values.length; i++)
            if (values[i] instanceof JsonValue json) {
                long begin = System.nanoTime();
                values[i] = JSON.toJson(json.value);
                metrics.jsonNanos += System.nanoTime() - begin;
            }
        db.row(table, values);
        metrics.rowsWritten++;
    }

    void writeTo(SnapshotDatabase db, Metrics metrics) throws Exception {
        for (Row row : rows) write(db, metrics, row.table, row.values.clone());
        for (ResourceRead resource : resources) {
            long begin = System.nanoTime();
            byte[] bytes;
            try (var input = resource.input) {
                bytes = input.readAllBytes();
            } catch (IOException | RuntimeException error) {
                metrics.resourceIoNanos += System.nanoTime() - begin;
                write(
                        db,
                        metrics,
                        "diagnostics",
                        resource.diagnostic,
                        resource.kind,
                        resource.id,
                        "resource",
                        "partial",
                        "",
                        "RESOURCE_UNAVAILABLE",
                        error.toString());
                if (!resource.kind.equals("tag"))
                    metrics.resourceFailures.add(resource.kind + "\n" + resource.id);
                continue;
            }
            metrics.resourceIoNanos += System.nanoTime() - begin;
            begin = System.nanoTime();
            String body = new String(bytes, StandardCharsets.UTF_8);
            String hash =
                    HexFormat.of()
                            .formatHex(
                                    MessageDigest.getInstance("SHA-256")
                                            .digest(body.getBytes(StandardCharsets.UTF_8)));
            metrics.resourceHashNanos += System.nanoTime() - begin;
            metrics.resourcesRead++;
            String source =
                    resource.kind
                            + ":"
                            + resource.registry
                            + ":"
                            + resource.id
                            + (resource.kind.equals("tag") ? ":" + resource.stackIndex : "");
            write(
                    db,
                    metrics,
                    "sources",
                    source,
                    "resource_text",
                    resource.path,
                    resource.pack,
                    hash,
                    "unverified",
                    json(
                            resource.kind.equals("tag")
                                    ? Map.of(
                                            "body",
                                            body,
                                            "stack_index",
                                            resource.stackIndex,
                                            "runtime_correspondence",
                                            "merged contribution")
                                    : Map.of("runtime_correspondence", "unknown")));
            if (!resource.kind.equals("tag"))
                write(
                        db,
                        metrics,
                        "expressions",
                        resource.kind,
                        resource.id,
                        "resource_text",
                        "",
                        "ResourceManager.getResource",
                        "ok",
                        body,
                        source);
        }
        metrics.batches++;
    }

    public void close() {
        for (ResourceRead resource : resources)
            try {
                resource.close();
            } catch (IOException ignored) {
            }
    }
}
