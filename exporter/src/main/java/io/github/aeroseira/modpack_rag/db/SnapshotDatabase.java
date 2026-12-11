package io.github.aeroseira.modpack_rag.db;

import java.nio.file.Path;
import java.sql.*;
import java.util.Map;
import java.util.Properties;

/** One transaction, checked checkpoint, then independent read-only validation. No game APIs. */
public final class SnapshotDatabase implements AutoCloseable {
    private final Connection db;
    private boolean finished;
    private final Map<String, PreparedStatement> statements = new java.util.LinkedHashMap<>();
    private final Map<String, Integer> pending = new java.util.LinkedHashMap<>();
    private int pendingRows;
    private long rows, batches, enqueueNanos, flushNanos, commitNanos;

    public SnapshotDatabase(Path file) throws Exception {
        Driver driver =
                (Driver) Class.forName("org.sqlite.JDBC").getDeclaredConstructor().newInstance();
        db = driver.connect("jdbc:sqlite:" + file.toAbsolutePath(), new Properties());
        try (Statement s = db.createStatement()) {
            s.execute("PRAGMA foreign_keys=ON");
            s.execute("PRAGMA journal_mode=WAL");
            s.execute("PRAGMA synchronous=FULL");
            s.execute("PRAGMA temp_store=MEMORY");
            s.execute("PRAGMA cache_size=-20000");
        }
        db.setAutoCommit(false);
        try (Statement s = db.createStatement()) {
            s.execute("PRAGMA defer_foreign_keys=ON");
            // Schema and facts share the final FULL commit; no autocommit/fsync per DDL.
            for (String ddl : SnapshotSchema.ddl()) s.execute(ddl);
        }
        for (String ddl : SnapshotSchema.ddl()) {
            if (!ddl.startsWith("CREATE TABLE ")) continue;
            String name = ddl.substring("CREATE TABLE ".length()).split(" ", 2)[0];
            row("data_dictionary", name, SnapshotSchema.description(name));
        }
    }

    public void row(String table, Object... values) throws SQLException {
        long begin = System.nanoTime();
        PreparedStatement p = statements.get(table);
        if (p == null) {
            if (!table.matches("[a-z_]+")) throw new IllegalArgumentException("Invalid table");
            p =
                    db.prepareStatement(
                            "INSERT INTO "
                                    + table
                                    + " VALUES ("
                                    + String.join(
                                            ",", java.util.Collections.nCopies(values.length, "?"))
                                    + ")");
            statements.put(table, p);
        }
        for (int i = 0; i < values.length; i++) p.setObject(i + 1, values[i]);
        p.addBatch();
        pending.merge(table, 1, Integer::sum);
        pendingRows++;
        rows++;
        enqueueNanos += System.nanoTime() - begin;
        if (pendingRows >= 1024) flush();
    }

    public void flush() throws SQLException {
        long begin = System.nanoTime();
        for (var e : pending.entrySet())
            if (e.getValue() > 0) {
                statements.get(e.getKey()).executeBatch();
                batches++;
                e.setValue(0);
            }
        pendingRows = 0;
        flushNanos += System.nanoTime() - begin;
    }

    public void markResourceFailures(java.util.Set<String> failures) throws SQLException {
        flush();
        try (PreparedStatement p =
                db.prepareStatement(
                        "UPDATE objects SET status='partial' WHERE kind=? AND id=? AND"
                            + " status='ok'")) {
            for (String ref : failures) {
                int split = ref.indexOf('\n');
                p.setString(1, ref.substring(0, split));
                p.setString(2, ref.substring(split + 1));
                p.addBatch();
            }
            p.executeBatch();
        }
        try (Statement s = db.createStatement()) {
            String objectDomains =
                    "('item','block','fluid','entity','recipe','loot_table','loot_modifier','global_loot_modifiers')";
            String inventories =
                    "inventory_known=1 AND (domain IN "
                            + objectDomains
                            + " OR json_extract(details_json,'$.aggregate')='worldgen')";
            s.executeUpdate(
                    "UPDATE capabilities SET failed=(SELECT count(*) FROM objects o WHERE"
                        + " o.kind=CASE WHEN capabilities.domain='global_loot_modifiers' THEN"
                        + " 'loot_modifier' ELSE capabilities.domain END AND"
                        + " o.status='failed'),partial=(SELECT count(*) FROM objects o WHERE"
                        + " o.kind=CASE WHEN capabilities.domain='global_loot_modifiers' THEN"
                        + " 'loot_modifier' ELSE capabilities.domain END AND o.status='partial')"
                        + " WHERE "
                            + inventories);
            s.executeUpdate(
                    "UPDATE capabilities SET status=CASE WHEN failed+partial>0 THEN 'partial' ELSE"
                        + " 'ok' END WHERE "
                            + inventories);
            s.executeUpdate(
                    "UPDATE capabilities SET failed=(SELECT coalesce(sum(failed),0) FROM"
                        + " capabilities WHERE"
                        + " json_extract(details_json,'$.aggregate')='worldgen'),partial=(SELECT"
                        + " coalesce(sum(partial),0) FROM capabilities WHERE"
                        + " json_extract(details_json,'$.aggregate')='worldgen') WHERE"
                        + " domain='worldgen' AND status<>'unavailable'");
            s.executeUpdate(
                    "UPDATE capabilities SET status=CASE WHEN inventory_known=0 OR failed+partial>0"
                        + " THEN 'partial' ELSE 'ok' END WHERE domain='worldgen' AND"
                        + " status<>'unavailable'");
        }
    }

    public Map<String, Object> stats() {
        return Map.of(
                "rows",
                rows,
                "prepared_statements",
                statements.size(),
                "execute_batches",
                batches,
                "jdbc_enqueue_ms",
                enqueueNanos / 1e6,
                "jdbc_flush_ms",
                flushNanos / 1e6,
                "commit_checkpoint_ms",
                commitNanos / 1e6);
    }

    public void manifest(Map<String, String> values) throws SQLException {
        for (var e : values.entrySet()) row("manifest", e.getKey(), e.getValue());
    }

    public void finish() throws Exception {
        flush();
        SnapshotPublisher.fail("checkpoint");
        long begin = System.nanoTime();
        db.commit();
        db.setAutoCommit(true);
        try (Statement s = db.createStatement();
                ResultSet r = s.executeQuery("PRAGMA wal_checkpoint(TRUNCATE)")) {
            if (!r.next() || r.getInt(1) != 0 || r.getInt(2) != r.getInt(3))
                throw new SQLException("Checkpoint incomplete");
        }
        commitNanos = System.nanoTime() - begin;
        finished = true;
    }

    public void close() throws SQLException {
        try {
            if (!finished && !db.getAutoCommit()) db.rollback();
        } finally {
            try {
                for (var p : statements.values()) p.close();
            } finally {
                db.close();
            }
        }
    }

    public static void validate(Path file) throws Exception {
        SnapshotPublisher.fail("validate");
        Properties props = new Properties();
        props.setProperty("open_mode", "1");
        Driver driver =
                (Driver) Class.forName("org.sqlite.JDBC").getDeclaredConstructor().newInstance();
        try (Connection c = driver.connect("jdbc:sqlite:" + file.toAbsolutePath(), props);
                Statement s = c.createStatement()) {
            try (ResultSet r = s.executeQuery("PRAGMA integrity_check")) {
                if (!r.next() || !"ok".equals(r.getString(1)))
                    throw new SQLException("Integrity check failed");
            }
            try (ResultSet r = s.executeQuery("PRAGMA foreign_key_check")) {
                if (r.next()) throw new SQLException("Foreign key check failed");
            }
            try (ResultSet r = s.executeQuery("SELECT value FROM manifest WHERE key='format'")) {
                if (!r.next() || !SnapshotSchema.FORMAT.equals(r.getString(1)))
                    throw new SQLException("Invalid format");
            }
            try (ResultSet r =
                    s.executeQuery("SELECT value FROM manifest WHERE key='format_version'")) {
                if (!r.next() || !"1".equals(r.getString(1)))
                    throw new SQLException("Invalid version");
            }
            for (String key :
                    java.util.List.of(
                            "capture_uuid",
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
                            "resource_body_digest_status")) {
                try (PreparedStatement p =
                        c.prepareStatement("SELECT value FROM manifest WHERE key=?")) {
                    p.setString(1, key);
                    try (ResultSet r = p.executeQuery()) {
                        if (!r.next() || r.getString(1).isBlank())
                            throw new SQLException("Manifest missing: " + key);
                    }
                }
            }
            try (ResultSet r =
                    s.executeQuery(
                            "SELECT id FROM recipes EXCEPT SELECT id FROM objects WHERE"
                                + " kind='recipe'")) {
                if (r.next()) throw new SQLException("Recipe identity missing");
            }
            try (ResultSet r =
                    s.executeQuery(
                            "SELECT domain FROM capabilities WHERE attempted<0 OR retained<0 OR"
                                + " failed<0 OR partial<0 OR failed+partial>retained OR"
                                + " (inventory_known=1 AND attempted<>retained)")) {
                if (r.next())
                    throw new SQLException("Invalid inventory statistics: " + r.getString(1));
            }
            for (String kind :
                    new String[] {"item", "block", "fluid", "entity", "recipe", "loot_table"}) {
                try (ResultSet r =
                        s.executeQuery(
                                "SELECT retained,(SELECT count(*) FROM objects WHERE kind='"
                                        + kind
                                        + "') FROM capabilities WHERE domain='"
                                        + kind
                                        + "'")) {
                    if (!r.next() || r.getLong(1) != r.getLong(2))
                        throw new SQLException("Inventory missing/mismatched: " + kind);
                }
            }
            try (ResultSet r =
                    s.executeQuery(
                            "SELECT c.domain FROM capabilities c WHERE"
                                + " json_extract(c.details_json,'$.aggregate')='worldgen' AND"
                                + " c.retained<>(SELECT count(*) FROM objects o WHERE"
                                + " o.kind=c.domain)")) {
                if (r.next())
                    throw new SQLException("Worldgen inventory mismatch: " + r.getString(1));
            }
            try (ResultSet r =
                    s.executeQuery(
                            "SELECT c.domain FROM capabilities c WHERE c.domain LIKE 'tag:%' AND"
                                + " c.retained<>(SELECT count(*) FROM tags t WHERE"
                                + " 'tag:'||t.registry=c.domain)")) {
                if (r.next()) throw new SQLException("Tag inventory mismatch: " + r.getString(1));
            }
        }
    }
}
