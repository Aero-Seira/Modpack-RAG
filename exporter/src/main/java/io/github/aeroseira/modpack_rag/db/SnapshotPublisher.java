package io.github.aeroseira.modpack_rag.db;

import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;

/** Publishes an immutable directory before replacing the latest pointer. */
public final class SnapshotPublisher {
    private SnapshotPublisher() {}

    public static void fail(String phase) throws java.io.IOException {
        if (phase.equals(System.getProperty("modpack.rag.failAt")))
            throw new java.io.IOException("Injected failure: " + phase);
        if (Thread.currentThread().isInterrupted())
            throw new java.io.IOException("Capture interrupted");
    }

    public static String sha256(Path path) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (var in = Files.newInputStream(path)) {
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) >= 0; ) digest.update(buffer, 0, n);
        }
        return HexFormat.of().formatHex(digest.digest());
    }

    public static Path temporary(Path root, String uuid) throws Exception {
        Files.createDirectories(root.resolve("snapshots"));
        return Files.createTempDirectory(root, ".capture-" + uuid + "-");
    }

    private static void durableWrite(Path file, String text) throws Exception {
        Files.writeString(file, text, StandardCharsets.UTF_8, StandardOpenOption.CREATE_NEW);
        try (FileChannel channel = FileChannel.open(file, StandardOpenOption.WRITE)) {
            channel.force(true);
        }
    }

    public static Path publish(Path root, Path temp, String uuid, Runnable consistencyCheck)
            throws Exception {
        return publish(root, temp, uuid, consistencyCheck, new java.util.LinkedHashMap<>());
    }

    public static Path publish(
            Path root,
            Path temp,
            String uuid,
            Runnable consistencyCheck,
            java.util.Map<String, Object> timings)
            throws Exception {
        UUID.fromString(uuid);
        long begin = System.nanoTime();
        Path database = temp.resolve("snapshot.sqlite");
        SnapshotDatabase.validate(database);
        timings.put("validation_ms", (System.nanoTime() - begin) / 1e6);
        begin = System.nanoTime();
        if (Files.exists(temp.resolve("snapshot.sqlite-wal"))
                && Files.size(temp.resolve("snapshot.sqlite-wal")) != 0)
            throw new java.io.IOException("Non-empty WAL after close");
        String hash = sha256(database);
        timings.put("file_hash_ms", (System.nanoTime() - begin) / 1e6);
        begin = System.nanoTime();
        if (!database.toFile().setReadOnly())
            throw new java.io.IOException("Cannot mark fact database read-only");
        String json =
                "{\"format\":\""
                        + SnapshotSchema.FORMAT
                        + "\",\"version\":1,\"uuid\":\""
                        + uuid
                        + "\",\"sha256\":\""
                        + hash
                        + "\",\"database\":\"snapshot.sqlite\"}";
        durableWrite(temp.resolve("publication.json"), json + "\n");
        consistencyCheck.run();
        fail("publish");
        Path destination = root.resolve("snapshots").resolve(uuid);
        if (Files.exists(destination))
            throw new java.io.IOException("Snapshot UUID already published");
        Files.move(temp, destination, StandardCopyOption.ATOMIC_MOVE);
        Path pointer = root.resolve(".latest-" + uuid + ".json");
        try {
            durableWrite(
                    pointer,
                    "{\"publication\":\"snapshots/"
                            + uuid
                            + "/publication.json\",\"uuid\":\""
                            + uuid
                            + "\",\"sha256\":\""
                            + hash
                            + "\"}\n");
            consistencyCheck.run();
            fail("pointer");
            Files.move(
                    pointer,
                    root.resolve("latest.json"),
                    StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(pointer);
        }
        database = destination.resolve("snapshot.sqlite");
        timings.put("atomic_publish_ms", (System.nanoTime() - begin) / 1e6);
        return database;
    }

    public static void cleanup(Path temp) throws Exception {
        if (temp == null || !Files.exists(temp)) return;
        if (!temp.getFileName().toString().startsWith(".capture-"))
            throw new IllegalArgumentException("Not a capture directory");
        try (var paths = Files.walk(temp)) {
            for (Path p : paths.sorted(java.util.Comparator.reverseOrder()).toList()) {
                // A failed pre-publication consistency check may leave our staging DB read-only.
                if (!Files.isSymbolicLink(p)) {
                    var dos =
                            Files.getFileAttributeView(
                                    p, java.nio.file.attribute.DosFileAttributeView.class);
                    if (dos != null) dos.setReadOnly(false);
                }
                Files.delete(p);
            }
        }
    }
}
