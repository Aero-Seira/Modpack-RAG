package io.github.aeroseira.modpack_rag.client;

import com.google.gson.GsonBuilder;
import com.mojang.brigadier.arguments.StringArgumentType;

import io.github.aeroseira.modpack_rag.db.SnapshotPublisher;

import net.minecraft.client.Minecraft;
import net.minecraft.commands.Commands;
import net.minecraft.network.chat.Component;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.neoforge.client.event.RegisterClientCommandsEvent;

import java.nio.file.*;
import java.sql.Driver;
import java.util.*;
import java.util.concurrent.*;

/** Runs language access on the client thread, and file work on its caller's worker. */
public final class ClientSupplement {
    private ClientSupplement() {}

    @SubscribeEvent
    public static void commands(RegisterClientCommandsEvent event) {
        event.getDispatcher()
                .register(
                        Commands.literal("modpack_rag_language")
                                .then(
                                        Commands.argument(
                                                        "snapshot",
                                                        StringArgumentType.greedyString())
                                                .executes(
                                                        context -> {
                                                            Path file =
                                                                    Path.of(
                                                                            StringArgumentType
                                                                                    .getString(
                                                                                            context,
                                                                                            "snapshot"));
                                                            CompletableFuture.runAsync(
                                                                    () -> {
                                                                        try {
                                                                            Path saved = publish(file);
                                                                            feedback(Component.translatableWithFallback(
                                                                                    "modpack_rag.language.saved", "[Modpack-RAG] Language supplement saved to %s",
                                                                                    saved.toString()));
                                                                        } catch (Exception error) {
                                                                            feedback(Component.translatableWithFallback(
                                                                                    "modpack_rag.language.failed", "[Modpack-RAG] Language supplement failed: %s",
                                                                                    String.valueOf(error.getMessage())));
                                                                        }
                                                                    });
                                                            return 1;
                                                        })));
    }

    private static void feedback(Component message) {
        Minecraft.getInstance()
                .execute(
                        () -> {
                            if (Minecraft.getInstance().player != null)
                                Minecraft.getInstance()
                                        .player
                                        .displayClientMessage(message, false);
                        });
    }

    public static Path publish(Path database) throws Exception {
        if (Files.isDirectory(database)) database = database.resolve("snapshot.sqlite");
        final Path file = database.toAbsolutePath();
        String digest = SnapshotPublisher.sha256(file);
        var keys = new TreeSet<String>();
        Driver driver =
                (Driver) Class.forName("org.sqlite.JDBC").getDeclaredConstructor().newInstance();
        Properties properties = new Properties();
        properties.setProperty("open_mode", "1");
        try (var connection = driver.connect("jdbc:sqlite:" + file, properties);
                var statement = connection.createStatement();
                var rows =
                        statement.executeQuery(
                                "SELECT DISTINCT translation_key FROM objects WHERE translation_key"
                                    + " IS NOT NULL ORDER BY translation_key")) {
            while (rows.next()) keys.add(rows.getString(1));
        }
        var future = new CompletableFuture<Map<String, Object>>();
        Minecraft.getInstance()
                .execute(
                        () -> {
                            try {
                                future.complete(LanguageCapture.capture(Minecraft.getInstance(), keys, digest));
                            } catch (Throwable error) {
                                future.completeExceptionally(error);
                            }
                        });
        var result = future.get(30, TimeUnit.SECONDS);
        Path temporary = file.resolveSibling(".supplement-" + UUID.randomUUID() + ".tmp");
        try {
            Files.writeString(
                    temporary,
                    new GsonBuilder().serializeNulls().disableHtmlEscaping().create().toJson(result) + "\n");
            Files.move(
                    temporary,
                    file.resolveSibling("supplement.json"),
                    StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING);
            return file.resolveSibling("supplement.json");
        } finally {
            Files.deleteIfExists(temporary);
        }
    }
}
