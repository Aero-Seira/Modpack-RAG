package io.github.aeroseira.modpack_rag.export;

import com.mojang.serialization.Codec;
import com.mojang.serialization.JsonOps;

import net.minecraft.core.Registry;
import net.minecraft.resources.ResourceLocation;
import net.neoforged.neoforge.registries.RegistryManager;
import net.neoforged.neoforge.registries.datamaps.DataMapType;

import java.util.TreeMap;

/** Final runtime maps, including custom types registered by mods. */
final class DataMapCapture {
    private final RuntimeCapture capture;

    DataMapCapture(RuntimeCapture capture) {
        this.capture = capture;
    }

    void inventory() {
        capture.counts.put("data_map", new int[3]);
        RegistryManager.getDataMaps().values().stream()
                .flatMap(types -> types.values().stream())
                .sorted(
                        java.util.Comparator.comparing(
                                type -> type.registryKey().location() + "/" + type.id()))
                .forEach(this::map);
    }

    private <R, T> void map(DataMapType<R, T> type) {
        String registryId = type.registryKey().location().toString();
        String id =
                type.id().getNamespace()
                        + ":"
                        + registryId.replace(':', '/')
                        + "/"
                        + type.id().getPath();
        capture.object(
                "data_map",
                id,
                () -> {
                    Registry<R> registry =
                            capture.server.registryAccess().registryOrThrow(type.registryKey());
                    capture.attributes.put("registry", registryId);
                    capture.attributes.put("map_id", type.id().toString());
                    capture.attributes.put("implementation_class", type.getClass().getName());
                    var values = new TreeMap<ResourceLocation, T>();
                    registry.getDataMap(type)
                            .forEach((key, value) -> values.put(key.location(), value));
                    capture.attributes.put("entries", values.size());
                    capture.encode(
                            "data_map",
                            id,
                            "Registry.getDataMap / DataMapType.codec",
                            () ->
                                    Codec.unboundedMap(ResourceLocation.CODEC, type.codec())
                                            .encodeStart(
                                                    capture.server
                                                            .registryAccess()
                                                            .createSerializationContext(
                                                                    JsonOps.INSTANCE),
                                                    values));
                });
    }
}
