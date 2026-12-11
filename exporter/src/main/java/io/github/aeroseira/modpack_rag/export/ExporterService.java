package io.github.aeroseira.modpack_rag.export;

import io.github.aeroseira.modpack_rag.ModpackRagExporter;
import io.github.aeroseira.modpack_rag.db.SnapshotDatabase;
import io.github.aeroseira.modpack_rag.db.SnapshotPublisher;

import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.neoforge.event.AddReloadListenerEvent;
import net.neoforged.neoforge.event.server.ServerStoppingEvent;
import net.neoforged.neoforge.event.tick.ServerTickEvent;

import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.*;

/** Budgeted game-thread producer and bounded background formatting/JDBC consumer. */
public final class ExporterService {
    private static final ExporterService INSTANCE = new ExporterService();
    private static final AtomicLong EPOCH = new AtomicLong();
    private final AtomicBoolean running = new AtomicBoolean();
    private volatile MinecraftServer active;
    private volatile Thread worker;
    private volatile Session session;
    private volatile String phase = "idle";
    private String sessionId = UUID.randomUUID().toString();
    private java.lang.ref.WeakReference<MinecraftServer> sessionServer =
            new java.lang.ref.WeakReference<>(null);

    public static ExporterService get() {
        return INSTANCE;
    }

    public String phase() {
        return phase;
    }

    private ExporterService() {}

    @SubscribeEvent
    public static void reload(AddReloadListenerEvent event) {
        EPOCH.incrementAndGet();
    }

    @SubscribeEvent
    public static void stopping(ServerStoppingEvent event) {
        if (INSTANCE.active == event.getServer() && INSTANCE.worker != null)
            INSTANCE.worker.interrupt();
    }

    @SubscribeEvent
    public static void tick(ServerTickEvent.Post event) {
        Session current = INSTANCE.session;
        if (current != null && current.server == event.getServer()) current.pump();
    }

    private static <T> T onServer(MinecraftServer server, Supplier<T> action) throws Exception {
        CompletableFuture<T> future = new CompletableFuture<>();
        server.execute(
                () -> {
                    if (future.isCancelled()) return;
                    try {
                        future.complete(action.get());
                    } catch (Throwable e) {
                        future.completeExceptionally(e);
                    }
                });
        try {
            for (; ; ) {
                if (server.isStopped()) throw new CancellationException("Server stopped");
                try {
                    return future.get(250, TimeUnit.MILLISECONDS);
                } catch (TimeoutException ignored) {
                }
            }
        } finally {
            if (!future.isDone()) future.cancel(false);
        }
    }

    private static void progress(Consumer<Component> callback, String key, String fallback, Object... args) {
        ModpackRagExporter.LOGGER.info("[capture] {}", String.format(Locale.ROOT, fallback, args));
        try {
            callback.accept(Component.translatableWithFallback(key, fallback, args));
        } catch (RuntimeException e) {
            ModpackRagExporter.LOGGER.warn("Capture feedback could not be delivered", e);
        }
    }

    private static final class Session implements AutoCloseable {
        final MinecraftServer server;
        final RuntimeCapture capture;
        final CapturedBatch initial;
        final ArrayBlockingQueue<CapturedBatch> queue = new ArrayBlockingQueue<>(2);
        final int total;
        volatile Throwable failure;
        volatile int processed;
        boolean done, closed;
        long mainNanos, ticks;
        int highWater;
        int budgetTick = Integer.MIN_VALUE;
        int itemsRemaining;
        long nanosRemaining, dispatches;
        final AtomicBoolean scheduled = new AtomicBoolean();

        void requestPump() {
            if (scheduled.compareAndSet(false, true))
                server.execute(
                        () -> {
                            scheduled.set(false);
                            pump();
                        });
        }

        Session(MinecraftServer server, String uuid, String id) {
            this.server = server;
            capture = new RuntimeCapture(server, uuid, EPOCH.get(), id);
            initial = capture.drain(false);
            total = capture.tasks.size();
        }

        void checkWorker() {
            if (Thread.currentThread().isInterrupted() || server.isStopped())
                throw new CancellationException("Capture stopped/interrupted");
            if (EPOCH.get() != capture.epoch)
                throw new CancellationException("Resource reload invalidated capture");
            if (failure != null) throw new CompletionException(failure);
        }

        void checkGame() {
            checkWorker();
            if (server.getResourceManager() != capture.resourceManager)
                throw new CancellationException("Resource manager changed");
        }

        synchronized void pump() {
            if (done || closed || queue.remainingCapacity() == 0) return;
            if (server.getTickCount() != budgetTick) {
                budgetTick = server.getTickCount();
                nanosRemaining = Math.max(1, Long.getLong("modpack.rag.batchNanos", 4_000_000L));
                itemsRemaining =
                        Math.max(
                                1,
                                Integer.getInteger("modpack.rag.batchItems", Integer.MAX_VALUE));
                capture.batchMs.add(0.0);
                ticks++;
            }
            if (nanosRemaining <= 0 || itemsRemaining <= 0) return;
            long begin = System.nanoTime(), deadline = begin + nanosRemaining;
            dispatches++;
            double priorMillis = capture.batchMs.getLast();
            try {
                checkGame();
                do {
                    int before = capture.tasks.size();
                    CapturedBatch batch = capture.batch(deadline, itemsRemaining);
                    int count = before - capture.tasks.size();
                    processed += count;
                    itemsRemaining -= count;
                    try {
                        if (capture.tasks.isEmpty()) {
                            capture.batchMs.set(
                                    capture.batchMs.size() - 1,
                                    priorMillis + (System.nanoTime() - begin) / 1e6);
                            List<CapturedBatch.Row> rows = new ArrayList<>(batch.rows);
                            rows.addAll(capture.finish());
                            batch = new CapturedBatch(rows, batch.resources, true);
                            done = true;
                        }
                        // This producer is the only writer; the consumer can only free slots.
                        if (!queue.offer(batch))
                            throw new IllegalStateException("Capture queue capacity changed");
                        highWater = Math.max(highWater, queue.size());
                        batch = null;
                    } finally {
                        if (batch != null) batch.close();
                    }
                } while (!done
                        && itemsRemaining > 0
                        && queue.remainingCapacity() > 0
                        && System.nanoTime() < deadline);
            } catch (Throwable e) {
                failure = e;
                done = true;
                capture.closePendingResources();
            } finally {
                long elapsed = System.nanoTime() - begin;
                mainNanos += elapsed;
                nanosRemaining -= elapsed;
                capture.batchMs.set(capture.batchMs.size() - 1, priorMillis + elapsed / 1e6);
            }
        }

        synchronized Map<String, Object> stats() {
            return Map.of(
                    "server_read_ms",
                    mainNanos / 1e6,
                    "producer_ticks",
                    ticks,
                    "producer_dispatches",
                    dispatches,
                    "server_tick_ms",
                    List.copyOf(capture.batchMs),
                    "queue_high_water",
                    highWater,
                    "queue_capacity",
                    2,
                    "objects_read",
                    processed,
                    "tasks_total",
                    total,
                    "inventory_cpu_ms",
                    Double.parseDouble((String) capture.manifest.get("inventory_thread_ms")));
        }

        public synchronized void close() {
            closed = true;
            capture.closePendingResources();
            initial.close();
            CapturedBatch batch;
            while ((batch = queue.poll()) != null) batch.close();
        }
    }

    public void startAsync(MinecraftServer server, Consumer<Component> callback) {
        start(server, callback);
    }

    public CompletableFuture<Path> start(MinecraftServer server, Consumer<Component> callback) {
        CompletableFuture<Path> completion = new CompletableFuture<>();
        if (!running.compareAndSet(false, true)) {
            progress(callback, "modpack_rag.export.busy", "[Modpack-RAG] An export is already running.");
            completion.completeExceptionally(new IllegalStateException("Capture already active"));
            return completion;
        }
        if (sessionServer.get() != server) {
            sessionId = UUID.randomUUID().toString();
            sessionServer = new java.lang.ref.WeakReference<>(server);
        }
        active = server;
        long requested = System.nanoTime();
        worker =
                new Thread(
                        () -> {
                            Path temp = null, result = null;
                            Throwable error = null;
                            Session current = null;
                            Map<String, Object> timings = new LinkedHashMap<>();
                            CapturedBatch.Metrics work = new CapturedBatch.Metrics();
                            try {
                                String uuid = UUID.randomUUID().toString();
                                Path root = server.getServerDirectory().resolve("modpack-rag");
                                temp = SnapshotPublisher.temporary(root, uuid);
                                phase = "inventory";
                                progress(callback, "modpack_rag.export.inventory", "[Modpack-RAG] Reading the game inventory…");
                                long begin = System.nanoTime();
                                current =
                                        onServer(
                                                server, () -> new Session(server, uuid, sessionId));
                                timings.put(
                                        "inventory_dispatch_ms", (System.nanoTime() - begin) / 1e6);
                                session = current;
                                phase = "capture";
                                current.requestPump();
                                progress(callback, "modpack_rag.export.capture", "[Modpack-RAG] Capturing and writing batches…");
                                begin = System.nanoTime();
                                Map<String, Object> databaseStats;
                                try (SnapshotDatabase database =
                                        new SnapshotDatabase(temp.resolve("snapshot.sqlite"))) {
                                    timings.put(
                                            "database_setup_ms", (System.nanoTime() - begin) / 1e6);
                                    begin = System.nanoTime();
                                    try (var initial = current.initial) {
                                        initial.writeTo(database, work);
                                    }
                                    long waited = 0, lastProgress = System.nanoTime();
                                    for (; ; ) {
                                        current.checkWorker();
                                        long wait = System.nanoTime();
                                        CapturedBatch batch =
                                                current.queue.poll(250, TimeUnit.MILLISECONDS);
                                        waited += System.nanoTime() - wait;
                                        if (batch == null) current.requestPump();
                                        if (batch != null)
                                            try (batch) {
                                                current.requestPump();
                                                current.checkWorker();
                                                batch.writeTo(database, work);
                                                if (batch.last) break;
                                            }
                                        if (System.nanoTime() - lastProgress
                                                > TimeUnit.SECONDS.toNanos(5)) {
                                            boolean paused = onServer(server, server::isPaused);
                                            String key = paused ? "modpack_rag.export.paused" : "modpack_rag.export.progress";
                                            String fallback = paused
                                                    ? "[Modpack-RAG] Game paused. Read %s/%s entries, wrote %s rows."
                                                    : "[Modpack-RAG] Read %s/%s entries, wrote %s rows.";
                                            progress(callback, key, fallback, current.processed, current.total, work.rowsWritten);
                                            lastProgress = System.nanoTime();
                                        }
                                    }
                                    current.checkWorker();
                                    database.markResourceFailures(work.resourceFailures);
                                    timings.put("pipeline_ms", (System.nanoTime() - begin) / 1e6);
                                    timings.put("writer_queue_wait_ms", waited / 1e6);
                                    timings.putAll(current.stats());
                                    timings.putAll(work.values());
                                    phase = "closing";
                                    progress(callback, "modpack_rag.export.commit", "[Modpack-RAG] Committing the snapshot database…");
                                    database.finish();
                                    databaseStats = database.stats();
                                }
                                timings.putAll(databaseStats);
                                Session completed = current;
                                Runnable check =
                                        () -> {
                                            try {
                                                onServer(
                                                        server,
                                                        () -> {
                                                            completed.checkGame();
                                                            return true;
                                                        });
                                            } catch (Exception e) {
                                                throw new CancellationException(e.toString());
                                            }
                                        };
                                phase = "publishing";
                                progress(callback, "modpack_rag.export.publish", "[Modpack-RAG] Validating, hashing and publishing the snapshot…");
                                result =
                                        SnapshotPublisher.publish(root, temp, uuid, check, timings);
                                if (net.neoforged.fml.loading.FMLEnvironment.dist
                                        == net.neoforged.api.distmarker.Dist.CLIENT) {
                                    try {
                                        io.github.aeroseira.modpack_rag.client.ClientSupplement
                                                .publish(result);
                                    } catch (Exception supplementError) {
                                        ModpackRagExporter.LOGGER.warn(
                                                "Snapshot published; client language supplement"
                                                    + " failed",
                                                supplementError);
                                        progress(
                                                callback,
                                                "modpack_rag.export.supplement_failed", "[Modpack-RAG] Snapshot saved. Language supplement failed: %s", String.valueOf(supplementError.getMessage()));
                                    }
                                }
                                timings.put("total_ms", (System.nanoTime() - requested) / 1e6);
                                try {
                                    var publication =
                                            com.google.gson.JsonParser.parseString(
                                                            Files.readString(
                                                                    result.resolveSibling(
                                                                            "publication.json")))
                                                    .getAsJsonObject();
                                    Map<String, Object> report =
                                            Map.of(
                                                    "capture_uuid",
                                                    uuid,
                                                    "snapshot_sha256",
                                                    publication.get("sha256").getAsString(),
                                                    "exporter_version",
                                                    ModpackRagExporter.version(),
                                                    "stages_overlap",
                                                    true,
                                                    "timings",
                                                    timings);
                                    Path reportTemp = result.resolveSibling(".timings.json.tmp");
                                    Files.writeString(
                                            reportTemp, CapturedBatch.JSON.toJson(report));
                                    Files.move(
                                            reportTemp,
                                            result.resolveSibling("timings.json"),
                                            StandardCopyOption.ATOMIC_MOVE);
                                } catch (Exception e) {
                                    ModpackRagExporter.LOGGER.warn(
                                            "Snapshot is valid, but timing report could not be"
                                                + " saved",
                                            e);
                                }
                                ModpackRagExporter.LOGGER.info(
                                        "Snapshot published: {} | timings={}",
                                        result,
                                        CapturedBatch.JSON.toJson(timings));
                                progress(
                                        callback,
                                        "modpack_rag.export.done", "[Modpack-RAG] Saved %s in %s ms. See timings.json for phase timings.",
                                        result.toString(), Math.round((Double) timings.get("total_ms")));
                            } catch (Throwable e) {
                                error = e;
                                ModpackRagExporter.LOGGER.error(
                                        "Snapshot capture failed (phase={})", phase, e);
                                progress(callback, "modpack_rag.export.failed", "[Modpack-RAG] Export failed during %s: %s", phase, String.valueOf(e.getMessage()));
                            } finally {
                                if (current != null) current.close();
                                session = null;
                                try {
                                    SnapshotPublisher.cleanup(temp);
                                } catch (Exception e) {
                                    ModpackRagExporter.LOGGER.warn("Capture cleanup failed", e);
                                }
                                active = null;
                                worker = null;
                                phase = "idle";
                                running.set(false);
                            }
                            if (error == null) completion.complete(result);
                            else completion.completeExceptionally(error);
                        },
                        "modpack-rag-capture");
        worker.setDaemon(true);
        worker.start();
        return completion;
    }
}
