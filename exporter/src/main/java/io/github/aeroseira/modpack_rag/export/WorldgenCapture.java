package io.github.aeroseira.modpack_rag.export;

import com.mojang.serialization.JsonOps;

import net.minecraft.core.registries.Registries;
import net.minecraft.resources.RegistryDataLoader;
import net.minecraft.resources.ResourceKey;
import net.minecraft.world.level.biome.Biome;
import net.minecraft.world.level.biome.BiomeGenerationSettings;
import net.minecraft.world.level.biome.BiomeSpecialEffects;
import net.minecraft.world.level.biome.MobSpawnSettings;
import net.minecraft.world.level.chunk.ChunkGenerator;
import net.minecraft.world.level.dimension.LevelStem;
import net.minecraft.world.level.levelgen.structure.Structure;
import net.neoforged.neoforge.common.world.BiomeModifier;
import net.neoforged.neoforge.common.world.StructureModifier;
import net.neoforged.neoforge.registries.NeoForgeRegistries;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

/** Registry definitions and effective settings; never generates or searches chunks. */
final class WorldgenCapture {
    private final RuntimeCapture capture;
    private final Map<String, String> registries = new TreeMap<>();
    private final Map<String, String> errors = new TreeMap<>();

    WorldgenCapture(RuntimeCapture capture) {
        this.capture = capture;
    }

    void inventory() {
        Stream.concat(
                        Stream.concat(
                                RegistryDataLoader.WORLDGEN_REGISTRIES.stream()
                                        .filter(
                                                data ->
                                                        data.key()
                                                                        .location()
                                                                        .getPath()
                                                                        .startsWith("worldgen/")
                                                                || data.key()
                                                                        .equals(
                                                                                Registries
                                                                                        .DIMENSION_TYPE)),
                                RegistryDataLoader.DIMENSION_REGISTRIES.stream()),
                        Stream.of(
                                new RegistryDataLoader.RegistryData<>(
                                        NeoForgeRegistries.Keys.BIOME_MODIFIERS,
                                        BiomeModifier.DIRECT_CODEC,
                                        false),
                                new RegistryDataLoader.RegistryData<>(
                                        NeoForgeRegistries.Keys.STRUCTURE_MODIFIERS,
                                        StructureModifier.DIRECT_CODEC,
                                        false)))
                .forEach(this::registry);
    }

    private <T> void registry(RegistryDataLoader.RegistryData<T> data) {
        String registryId = data.key().location().toString();
        String kind = data.key().location().getPath().replace("worldgen/", "");
        registries.put(kind, registryId);
        var registry = capture.server.registryAccess().registry(data.key());
        if (registry.isEmpty()) {
            errors.put(kind, "Registry is absent from server.registryAccess()");
            capture.diag(
                    kind,
                    registryId,
                    "inventory",
                    "",
                    "WORLDGEN_REGISTRY_UNAVAILABLE",
                    errors.get(kind));
            return;
        }
        capture.counts.put(kind, new int[3]);
        capture.registry(
                kind,
                registry.get(),
                (id, value) -> {
                    String objectId = id.toString();
                    capture.attributes.put("registry", registryId);
                    capture.attributes.put("implementation_class", value.getClass().getName());
                    var ops =
                            capture.server
                                    .registryAccess()
                                    .createSerializationContext(JsonOps.INSTANCE);
                    capture.encode(
                            kind,
                            objectId,
                            "RegistryDataLoader.elementCodec.encodeStart [" + registryId + "]",
                            () -> {
                                var encoded = data.elementCodec().encodeStart(ops, value);
                                encoded.result()
                                        .filter(json -> json.isJsonObject())
                                        .ifPresent(
                                                json -> {
                                                    var type = json.getAsJsonObject().get("type");
                                                    if (type != null && type.isJsonPrimitive())
                                                        capture.attributes.put(
                                                                "type", type.getAsString());
                                                });
                                return encoded;
                            });
                    if (value instanceof Biome biome) {
                        // NeoForge's DIRECT_CODEC deliberately encodes the original settings.
                        capture.observeCodec(
                                kind,
                                objectId,
                                "/effective_generation_settings",
                                "Biome.getGenerationSettings / BiomeGenerationSettings.CODEC",
                                () ->
                                        BiomeGenerationSettings.CODEC
                                                .codec()
                                                .encodeStart(ops, biome.getGenerationSettings()));
                        capture.observeCodec(
                                kind,
                                objectId,
                                "/effective_mob_spawn_settings",
                                "Biome.getMobSettings / MobSpawnSettings.CODEC",
                                () ->
                                        MobSpawnSettings.CODEC
                                                .codec()
                                                .encodeStart(ops, biome.getMobSettings()));
                        capture.observeCodec(
                                kind,
                                objectId,
                                "/effective_climate",
                                "Biome.getModifiedClimateSettings / Biome.ClimateSettings.CODEC",
                                () ->
                                        Biome.ClimateSettings.CODEC
                                                .codec()
                                                .encodeStart(
                                                        ops, biome.getModifiedClimateSettings()));
                        capture.observeCodec(
                                kind,
                                objectId,
                                "/effective_effects",
                                "Biome.getModifiedSpecialEffects / BiomeSpecialEffects.CODEC",
                                () ->
                                        BiomeSpecialEffects.CODEC.encodeStart(
                                                ops, biome.getModifiedSpecialEffects()));
                        capture.attributes.put(
                                "modifiers_applied",
                                biome.modifiableBiomeInfo().getModifiedBiomeInfo() != null);
                    } else if (value instanceof Structure structure) {
                        capture.observeCodec(
                                kind,
                                objectId,
                                "/effective_structure_settings",
                                "Structure.getModifiedStructureSettings / StructureSettings.CODEC",
                                () ->
                                        Structure.StructureSettings.CODEC
                                                .codec()
                                                .encodeStart(
                                                        ops,
                                                        structure.getModifiedStructureSettings()));
                        capture.attributes.put(
                                "modifiers_applied",
                                structure.modifiableStructureInfo().getModifiedStructureInfo()
                                        != null);
                    } else if (value instanceof LevelStem) {
                        var level =
                                capture.server.getLevel(
                                        ResourceKey.create(Registries.DIMENSION, id));
                        capture.attributes.put("loaded", level != null);
                        if (level != null)
                            capture.observeCodec(
                                    kind,
                                    objectId,
                                    "/effective_chunk_generator",
                                    "ServerChunkCache.getGenerator / ChunkGenerator.CODEC",
                                    () ->
                                            ChunkGenerator.CODEC.encodeStart(
                                                    ops, level.getChunkSource().getGenerator()));
                    }
                    capture.resource(
                            kind, objectId, Registries.elementsDirPath(data.key()) + "/", "");
                });
    }

    boolean owns(String kind) {
        return registries.containsKey(kind);
    }

    void capabilities() {
        int[] total = new int[3];
        for (var entry : registries.entrySet()) {
            String kind = entry.getKey();
            int[] counts = capture.counts.getOrDefault(kind, new int[3]);
            for (int i = 0; i < total.length; i++) total[i] += counts[i];
            var details = new LinkedHashMap<String, Object>();
            details.put("aggregate", "worldgen");
            details.put("registry", entry.getValue());
            details.put(
                    "scope",
                    "runtime registry definitions, final tags, codec and selected resource;"
                        + " effective biome/structure settings and loaded dimension generators are"
                        + " separate observations");
            if (errors.containsKey(kind)) details.put("reason", errors.get(kind));
            capture.row(
                    "capabilities",
                    kind,
                    errors.containsKey(kind)
                            ? "unavailable"
                            : counts[1] + counts[2] > 0 ? "partial" : "ok",
                    errors.containsKey(kind) ? 0 : 1,
                    counts[0],
                    counts[0],
                    counts[1],
                    counts[2],
                    CapturedBatch.json(details));
        }
        capture.row(
                "capabilities",
                "worldgen",
                !errors.isEmpty() || total[1] + total[2] > 0 ? "partial" : "ok",
                errors.isEmpty() ? 1 : 0,
                total[0],
                total[0],
                total[1],
                total[2],
                CapturedBatch.json(
                        Map.of(
                                "registries",
                                registries,
                                "scope",
                                "listed runtime registry definitions and effective settings only",
                                "gaps",
                                java.util.List.of(
                                        "generated chunk positions and structure template NBT"
                                            + " bodies are not collected",
                                        "arbitrary code hooks and custom datapack registries"
                                            + " outside the listed registries are not collected",
                                        "registry definitions load at world startup; resource"
                                            + " reload does not reload worldgen registries"))));
    }
}
