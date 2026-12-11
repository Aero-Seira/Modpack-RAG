package io.github.aeroseira.modpack_rag.export;

import com.google.gson.*;
import com.mojang.serialization.DataResult;
import com.mojang.serialization.JsonOps;

import io.github.aeroseira.modpack_rag.ModpackRagExporter;
import io.github.aeroseira.modpack_rag.db.SnapshotSchema;

import net.minecraft.core.Registry;
import net.minecraft.core.component.DataComponentMap;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.ResourceKey;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.crafting.Recipe;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.item.crafting.ShapedRecipe;
import net.minecraft.world.level.storage.loot.LootTable;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.fml.ModList;
import net.neoforged.fml.loading.FMLEnvironment;
import net.neoforged.neoforge.common.NeoForgeEventHandler;
import net.neoforged.neoforge.common.loot.IGlobalLootModifier;
import net.neoforged.neoforge.common.loot.LootModifierManager;
import net.neoforged.neoforge.registries.NeoForgeRegistries;

import java.time.Instant;
import java.util.*;

/** All methods and closures run on the server thread. Only detached SQL values leave it. */
final class RuntimeCapture {
    static final Gson JSON = new GsonBuilder().disableHtmlEscaping().serializeNulls().create();

    final MinecraftServer server;
    final String uuid;
    final long epoch;
    final Object resourceManager;
    final ArrayDeque<Runnable> tasks = new ArrayDeque<>();
    final List<CapturedBatch.Row> rows = new ArrayList<>();
    final Map<String, int[]> counts = new TreeMap<>();
    final List<CapturedBatch.ResourceRead> resources = new ArrayList<>();
    final Set<ResourceLocation> lootIds = new HashSet<>();
    final Map<String, Object> manifest = new LinkedHashMap<>();
    final List<Double> batchMs = new ArrayList<>();
    final WorldgenCapture worldgen;
    int diagnostic;
    int fuelFailures;
    String status;
    String translation;
    String lootModifierInventoryError;
    final Map<String, Object> attributes = new LinkedHashMap<>();
    long started = System.nanoTime();

    interface Checked {
        void run() throws Exception;
    }

    RuntimeCapture(MinecraftServer server, String uuid, long epoch, String session) {
        this.server = server;
        this.uuid = uuid;
        this.epoch = epoch;
        this.resourceManager = server.getResourceManager();
        this.worldgen = new WorldgenCapture(this);
        manifest.put("format", SnapshotSchema.FORMAT);
        manifest.put("format_version", "1");
        manifest.put("capture_uuid", uuid);
        manifest.put("session_uuid", session);
        manifest.put("started_at", Instant.now().toString());
        manifest.put("minecraft_version", server.getServerVersion());
        manifest.put(
                "neoforge_version",
                ModList.get()
                        .getModContainerById("neoforge")
                        .map(c -> c.getModInfo().getVersion().toString())
                        .orElse("unknown"));
        manifest.put("exporter_version", ModpackRagExporter.version());
        manifest.put(
                "environment", FMLEnvironment.dist == Dist.CLIENT ? "integrated" : "dedicated");
        manifest.put("enabled_packs", JSON.toJson(server.getPackRepository().getSelectedIds()));
        manifest.put("resource_generation", Long.toString(epoch));
        manifest.put(
                "consistency_scope",
                "server-thread batches; reload epoch and resource-manager identity; arbitrary mod"
                    + " mutable state is not frozen");
        manifest.put(
                "resource_body_digest_status",
                "partial: selected recipe/loot/tag/loot-modifier/worldgen resources; runtime"
                    + " correspondence unverified");
        ModList.get().getMods().stream()
                .sorted(Comparator.comparing(m -> m.getModId()))
                .forEach(
                        m ->
                                row(
                                        "mods",
                                        m.getModId(),
                                        m.getVersion().toString(),
                                        m.getDisplayName()));
        lootIds.addAll(server.reloadableRegistries().getKeys(Registries.LOOT_TABLE));
        inventory();
        manifest.put("inventory_thread_ms", Double.toString((System.nanoTime() - started) / 1e6));
    }

    void row(String table, Object... values) {
        rows.add(new CapturedBatch.Row(table, values));
    }

    void diag(String kind, String id, String phase, String ptr, String code, String message) {
        row(
                "diagnostics",
                ++diagnostic,
                kind,
                id,
                phase,
                "partial",
                ptr,
                code,
                message == null ? code : message);
        if ("ok".equals(status)) status = "partial";
    }

    void observe(String kind, String id, String ptr, String api, CheckedValue value) {
        try {
            row("observations", kind, id, ptr, api, "ok", CapturedBatch.json(value.get()));
        } catch (Exception e) {
            if (ptr.equals("/fuel")) fuelFailures++;
            row("observations", kind, id, ptr, api, "failed", null);
            diag(kind, id, "observation", ptr, "READ_FAILED", e.toString());
        }
    }

    interface CheckedValue {
        Object get() throws Exception;
    }

    void observeCodec(String kind, String id, String ptr, String api, Encoder encoder) {
        String result = "failed";
        Object body = null;
        try {
            var encoded = encoder.encode();
            var value =
                    encoded.resultOrPartial(
                            message ->
                                    diag(kind, id, "observation", ptr, "ENCODE_PARTIAL", message));
            result =
                    encoded.error().isPresent() ? (value.isPresent() ? "partial" : "failed") : "ok";
            body = value.map(CapturedBatch::json).orElse(null);
        } catch (Exception | LinkageError e) {
            diag(kind, id, "observation", ptr, "ENCODE_FAILED", e.toString());
        }
        row("observations", kind, id, ptr, api, result, body);
        if (!result.equals("ok") && status.equals("ok")) status = "partial";
    }

    void object(String kind, String id, Checked read) {
        counts.computeIfAbsent(kind, k -> new int[3])[0]++;
        tasks.add(
                () -> {
                    status = "ok";
                    translation = null;
                    attributes.clear();
                    try {
                        read.run();
                    } catch (Exception | LinkageError e) {
                        status = "failed";
                        diag(kind, id, "observation", "", "READ_FAILED", e.toString());
                    }
                    row(
                            "objects",
                            kind,
                            id,
                            id.split(":", 2)[0],
                            translation,
                            status,
                            CapturedBatch.json(attributes));
                    if (status.equals("failed")) counts.get(kind)[1]++;
                    else if (status.equals("partial")) counts.get(kind)[2]++;
                });
    }

    <T> void registry(String kind, Registry<T> registry, Reader<T> reader) {
        registry.keySet().stream()
                .sorted()
                .forEach(
                        id -> object(kind, id.toString(), () -> reader.read(id, registry.get(id))));
        tags(registry);
    }

    interface Reader<T> {
        void read(ResourceLocation id, T value) throws Exception;
    }

    <T> void tags(Registry<T> registry) {
        String registryId = registry.key().location().toString();
        var tags =
                registry.getTags()
                        .sorted(Comparator.comparing(p -> p.getFirst().location().toString()))
                        .toList();
        int[] stats = counts.computeIfAbsent("tag:" + registryId, k -> new int[3]);
        stats[0] = tags.size();
        for (var pair : tags)
            tasks.add(
                    () -> {
                        String id = pair.getFirst().location().toString();
                        try {
                            var members =
                                    pair.getSecond().stream()
                                            .map(h -> registry.getKey(h.value()).toString())
                                            .sorted()
                                            .toList();
                            row("tags", registryId, id, "ok", 1);
                            for (String member : members)
                                row("tag_members", registryId, id, member);
                        } catch (Exception e) {
                            row("tags", registryId, id, "failed", 0);
                            stats[1]++;
                            diag(
                                    "tag",
                                    registryId + "/" + id,
                                    "members",
                                    "",
                                    "TAG_READ_FAILED",
                                    e.toString());
                        }
                        resource(
                                "tag",
                                id,
                                Registries.tagsDirPath(registry.key()) + "/",
                                registryId);
                    });
    }

    void inventory() {
        for (String kind : List.of("item", "block", "fluid", "entity", "recipe", "loot_table"))
            counts.put(kind, new int[3]);
        registry(
                "item",
                BuiltInRegistries.ITEM,
                (id, item) -> {
                    translation = item.getDescriptionId();
                    attributes.put("implementation_class", item.getClass().getName());
                    ItemStack stack = item.getDefaultInstance();
                    attributes.put("max_stack", stack.getMaxStackSize());
                    attributes.put("max_damage", stack.getMaxDamage());
                    attributes.put("enchant_value", item.getEnchantmentValue(stack));
                    attributes.put("rarity", stack.getRarity().getSerializedName());
                    observe(
                            "item",
                            id.toString(),
                            "/crafting_remainder",
                            "ItemStack.getCraftingRemainingItem [default stack]",
                            () -> stackValue(stack.getCraftingRemainingItem()));
                    observe(
                            "item",
                            id.toString(),
                            "/fuel",
                            "ItemStack.getBurnTime [default stack; recipe type specified]",
                            () ->
                                    Map.of(
                                            "minecraft:smelting",
                                                    stack.getBurnTime(
                                                            net.minecraft.world.item.crafting
                                                                    .RecipeType.SMELTING),
                                            "minecraft:blasting",
                                                    stack.getBurnTime(
                                                            net.minecraft.world.item.crafting
                                                                    .RecipeType.BLASTING),
                                            "minecraft:smoking",
                                                    stack.getBurnTime(
                                                            net.minecraft.world.item.crafting
                                                                    .RecipeType.SMOKING)));
                    observe(
                            "item",
                            id.toString(),
                            "/default_components",
                            "DataComponentMap.CODEC",
                            () -> {
                                var encoded =
                                        DataComponentMap.CODEC.encodeStart(
                                                server.registryAccess()
                                                        .createSerializationContext(
                                                                JsonOps.INSTANCE),
                                                stack.getComponents());
                                return encoded.getOrThrow();
                            });
                });
        registry(
                "block",
                BuiltInRegistries.BLOCK,
                (id, block) -> {
                    translation = block.getDescriptionId();
                    attributes.put("implementation_class", block.getClass().getName());
                    var state = block.defaultBlockState();
                    attributes.put(
                            "property_context",
                            Map.of(
                                    "state",
                                    state.toString(),
                                    "dimension",
                                    server.overworld().dimension().location().toString(),
                                    "position",
                                    List.of(0, 0, 0)));
                    attributes.put("resistance", block.getExplosionResistance());
                    attributes.put(
                            "hardness",
                            state.getDestroySpeed(
                                    server.overworld(), net.minecraft.core.BlockPos.ZERO));
                    attributes.put(
                            "item_id", BuiltInRegistries.ITEM.getKey(block.asItem()).toString());
                    attributes.put("light_emission", state.getLightEmission());
                    attributes.put("requires_correct_tool", state.requiresCorrectToolForDrops());
                    var target = block.getLootTable();
                    if (target != null)
                        binding(
                                "block",
                                id.toString(),
                                target.location().toString(),
                                "Block.getLootTable");
                });
        registry(
                "fluid",
                BuiltInRegistries.FLUID,
                (id, fluid) ->
                        attributes.put("default_state", fluid.defaultFluidState().toString()));
        registry(
                "entity",
                BuiltInRegistries.ENTITY_TYPE,
                (id, entity) -> {
                    translation = entity.getDescriptionId();
                    attributes.put("category", entity.getCategory().getName());
                    var target = entity.getDefaultLootTable();
                    if (target != null)
                        binding(
                                "entity",
                                id.toString(),
                                target.location().toString(),
                                "EntityType.getDefaultLootTable");
                });
        for (var holder :
                server.getRecipeManager().getRecipes().stream()
                        .sorted(Comparator.comparing(r -> r.id().toString()))
                        .toList()) {
            String id = holder.id().toString();
            object("recipe", id, () -> recipe(holder));
        }
        var loot = server.reloadableRegistries();
        for (var id : loot.getKeys(Registries.LOOT_TABLE).stream().sorted().toList())
            object(
                    "loot_table",
                    id.toString(),
                    () -> {
                        var table =
                                loot.getLootTable(ResourceKey.create(Registries.LOOT_TABLE, id));
                        encode(
                                "loot_table",
                                id.toString(),
                                "LootTable.DIRECT_CODEC.encodeStart",
                                () ->
                                        LootTable.DIRECT_CODEC.encodeStart(
                                                loot.get()
                                                        .createSerializationContext(
                                                                JsonOps.INSTANCE),
                                                table));
                        resource("loot_table", id.toString(), "loot_table/", "");
                    });
        lootModifiers();
        worldgen.inventory();
        new DataMapCapture(this).inventory();
    }

    @SuppressWarnings("unchecked")
    void lootModifiers() {
        try {
            // NeoForge 21.1 exposes values publicly, but keeps their IDs in this map.
            var instance = NeoForgeEventHandler.class.getDeclaredField("INSTANCE");
            instance.setAccessible(true);
            var entries = LootModifierManager.class.getDeclaredField("registeredLootModifiers");
            entries.setAccessible(true);
            var active =
                    new LinkedHashMap<>(
                            (Map<ResourceLocation, IGlobalLootModifier>)
                                    entries.get(instance.get(null)));
            counts.put("loot_modifier", new int[3]);
            int order = 0;
            for (var entry : active.entrySet()) {
                String id = entry.getKey().toString();
                var modifier = entry.getValue();
                int index = order++;
                object(
                        "loot_modifier",
                        id,
                        () -> {
                            attributes.put("active", true);
                            attributes.put("application_index", index);
                            attributes.put("implementation_class", modifier.getClass().getName());
                            try {
                                attributes.put(
                                        "serializer",
                                        Objects.toString(
                                                NeoForgeRegistries.GLOBAL_LOOT_MODIFIER_SERIALIZERS
                                                        .getKey(modifier.codec()),
                                                null));
                            } catch (Exception e) {
                                diag(
                                        "loot_modifier",
                                        id,
                                        "serializer",
                                        "",
                                        "SERIALIZER_FAILED",
                                        e.toString());
                            }
                            observe(
                                    "loot_modifier",
                                    id,
                                    "/activation",
                                    "LootModifierManager.registeredLootModifiers",
                                    () ->
                                            Map.of(
                                                    "active",
                                                    true,
                                                    "application_index",
                                                    index,
                                                    "hook",
                                                    "CommonHooks.modifyLoot"));
                            encode(
                                    "loot_modifier",
                                    id,
                                    "IGlobalLootModifier.DIRECT_CODEC.encodeStart",
                                    () ->
                                            IGlobalLootModifier.DIRECT_CODEC.encodeStart(
                                                    server.registryAccess()
                                                            .createSerializationContext(
                                                                    JsonOps.INSTANCE),
                                                    modifier));
                            resource("loot_modifier", id, "loot_modifiers/", "");
                        });
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError e) {
            lootModifierInventoryError = e.toString();
            diag(
                    "loot_modifier",
                    "neoforge:global_loot_modifiers",
                    "inventory",
                    "",
                    "GLM_INVENTORY_UNAVAILABLE",
                    lootModifierInventoryError);
        }
    }

    void binding(String kind, String source, String target, String api) {
        boolean resolved = lootIds.contains(ResourceLocation.parse(target));
        row(
                "bindings",
                kind,
                source,
                "loot_table",
                target,
                resolved ? 1 : 0,
                CapturedBatch.json(Map.of("api", api)));
        if (!resolved) diag(kind, source, "binding", "", "UNRESOLVED_REFERENCE", target);
    }

    interface Encoder {
        DataResult<JsonElement> encode() throws Exception;
    }

    String encode(String kind, String id, String api, Encoder encoder) {
        return encode(kind, id, api, encoder, null);
    }

    String encode(String kind, String id, String api, Encoder encoder, String expectedSerializer) {
        String result = "failed";
        Object body = null;
        try {
            var encoded = encoder.encode();
            var value =
                    encoded.resultOrPartial(
                            message -> diag(kind, id, "encoding", "", "ENCODE_PARTIAL", message));
            result =
                    encoded.error().isPresent() ? (value.isPresent() ? "partial" : "failed") : "ok";
            body = value.map(CapturedBatch::json).orElse(null);
            if (expectedSerializer != null && value.isPresent() && value.get().isJsonObject()) {
                var type = value.get().getAsJsonObject().get("type");
                if (type == null
                        || !type.isJsonPrimitive()
                        || !expectedSerializer.equals(type.getAsString()))
                    diag(
                            kind,
                            id,
                            "serializer",
                            "/type",
                            "SERIALIZER_CONFLICT",
                            "Expected " + expectedSerializer + ", encoded " + type);
            }
        } catch (Exception | LinkageError e) {
            diag(kind, id, "encoding", "", "ENCODE_FAILED", e.toString());
        }
        row("expressions", kind, id, "runtime_codec", "", api, result, body, null);
        if (!result.equals("ok")) status = result.equals("failed") ? "failed" : "partial";
        return result;
    }

    void recipe(RecipeHolder<?> holder) {
        String id = holder.id().toString();
        Recipe<?> recipe = holder.value();
        String type = null, serializer = null;
        try {
            type = Objects.toString(BuiltInRegistries.RECIPE_TYPE.getKey(recipe.getType()), null);
        } catch (Exception e) {
            diag("recipe", id, "type", "", "TYPE_FAILED", e.toString());
        }
        try {
            serializer =
                    Objects.toString(
                            BuiltInRegistries.RECIPE_SERIALIZER.getKey(recipe.getSerializer()),
                            null);
        } catch (Exception e) {
            diag("recipe", id, "serializer", "", "SERIALIZER_FAILED", e.toString());
        }
        attributes.put("implementation_class", recipe.getClass().getName());
        attributes.put("serializer_class", recipe.getSerializer().getClass().getName());
        String encoding =
                encode(
                        "recipe",
                        id,
                        "Recipe.CODEC.encodeStart",
                        () ->
                                Recipe.CODEC.encodeStart(
                                        server.registryAccess()
                                                .createSerializationContext(JsonOps.INSTANCE),
                                        recipe),
                        serializer);
        Integer width = null, height = null;
        String group = null;
        try {
            if (recipe instanceof ShapedRecipe shaped) {
                width = shaped.getWidth();
                height = shaped.getHeight();
            }
            group = recipe.getGroup();
        } catch (Exception e) {
            diag("recipe", id, "layout", "", "LAYOUT_FAILED", e.toString());
        }
        row("recipes", id, type, serializer, encoding, width, height, group);
        observe(
                "recipe",
                id,
                "/display_inputs",
                "Ingredient.getItems",
                () -> {
                    List<Object> slots = new ArrayList<>();
                    int slot = 0;
                    for (var ingredient : recipe.getIngredients()) {
                        List<Object> candidates = new ArrayList<>();
                        for (var stack : ingredient.getItems())
                            candidates.add(
                                    Map.of(
                                            "id",
                                            BuiltInRegistries.ITEM
                                                    .getKey(stack.getItem())
                                                    .toString(),
                                            "count",
                                            stack.getCount()));
                        slots.add(
                                Map.of(
                                        "slot",
                                        slot++,
                                        "empty",
                                        ingredient.isEmpty(),
                                        "custom",
                                        ingredient.isCustom(),
                                        "implementation_class",
                                        ingredient.isCustom()
                                                ? ingredient
                                                        .getCustomIngredient()
                                                        .getClass()
                                                        .getName()
                                                : ingredient.getClass().getName(),
                                        "candidates",
                                        candidates));
                    }
                    return slots;
                });
        observe(
                "recipe",
                id,
                "/display_result",
                "Recipe.getResultItem",
                () -> {
                    ItemStack stack = recipe.getResultItem(server.registryAccess());
                    return stackValue(stack);
                });
        observe(
                "recipe",
                id,
                "/result_remainder",
                "Recipe.getResultItem / ItemStack.getCraftingRemainingItem",
                () ->
                        stackValue(
                                recipe.getResultItem(server.registryAccess())
                                        .getCraftingRemainingItem()));
        resource("recipe", id, "recipe/", "");
    }

    Object stackValue(ItemStack stack) {
        var value = new LinkedHashMap<String, Object>();
        value.put("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
        value.put("count", stack.getCount());
        value.put("empty", stack.isEmpty());
        value.put(
                "components",
                DataComponentMap.CODEC
                        .encodeStart(
                                server.registryAccess()
                                        .createSerializationContext(JsonOps.INSTANCE),
                                stack.getComponents())
                        .getOrThrow());
        return value;
    }

    void resource(String kind, String id, String prefix, String registry) {
        try {
            var location = ResourceLocation.parse(id);
            var resourceId =
                    ResourceLocation.fromNamespaceAndPath(
                            location.getNamespace(), prefix + location.getPath() + ".json");
            var stack =
                    kind.equals("tag")
                            ? server.getResourceManager().getResourceStack(resourceId)
                            : server.getResourceManager().getResource(resourceId).stream().toList();
            int index = 0;
            for (var resource : stack) {
                // Open on the game thread; exclusive stream ownership moves to the writer.
                String pack = resource.sourcePackId();
                resources.add(
                        new CapturedBatch.ResourceRead(
                                resource.open(),
                                kind,
                                id,
                                registry,
                                resourceId.toString(),
                                pack,
                                ++diagnostic,
                                index++));
            }
        } catch (Exception e) {
            diag(kind, id, "resource", "", "RESOURCE_UNAVAILABLE", e.toString());
        }
    }

    CapturedBatch batch(long deadline, int limit) {
        int n = 0;
        do {
            if (tasks.isEmpty()) break;
            tasks.remove().run();
            n++;
        } while (n < limit && resources.size() < 32 && System.nanoTime() < deadline);
        return drain(false);
    }

    CapturedBatch drain(boolean last) {
        var batch = new CapturedBatch(rows, resources, last);
        rows.clear();
        resources.clear();
        return batch;
    }

    void closePendingResources() {
        for (var resource : resources)
            try {
                resource.close();
            } catch (Exception ignored) {
            }
        resources.clear();
    }

    List<CapturedBatch.Row> finish() {
        manifest.put("finished_at", Instant.now().toString());
        manifest.put("capture_elapsed_ms", Double.toString((System.nanoTime() - started) / 1e6));
        manifest.put("batch_timings_ms", CapturedBatch.json(batchMs));
        manifest.put(
                "enumerated_counts",
                CapturedBatch.json(
                        counts.entrySet().stream()
                                .collect(
                                        java.util.stream.Collectors.toMap(
                                                Map.Entry::getKey,
                                                e ->
                                                        java.util.Arrays.stream(e.getValue())
                                                                .boxed()
                                                                .toList()))));
        manifest.forEach((k, v) -> row("manifest", k, v));
        for (var e : counts.entrySet()) {
            if (worldgen.owns(e.getKey())) continue;
            var c = e.getValue();
            row(
                    "capabilities",
                    e.getKey(),
                    c[1] + c[2] > 0 ? "partial" : "ok",
                    1,
                    c[0],
                    c[0],
                    c[1],
                    c[2],
                    "{\"scope\":\"runtime enumeration\"}");
        }
        worldgen.capabilities();
        int[] glm = counts.getOrDefault("loot_modifier", new int[3]);
        row(
                "capabilities",
                "global_loot_modifiers",
                lootModifierInventoryError != null
                        ? "failed"
                        : glm[1] + glm[2] > 0 ? "partial" : "ok",
                lootModifierInventoryError == null ? 1 : 0,
                glm[0],
                glm[0],
                glm[1],
                glm[2],
                CapturedBatch.json(
                        lootModifierInventoryError == null
                                ? Map.of(
                                        "scope",
                                        "active runtime instances only; codec and selected"
                                            + " resource; no modifier execution",
                                        "identity_api",
                                        "NeoForgeEventHandler.INSTANCE /"
                                            + " LootModifierManager.registeredLootModifiers")
                                : Map.of("reason", lootModifierInventoryError)));
        for (String domain : List.of("block_interactions", "client_language", "client_icons"))
            row(
                    "capabilities",
                    domain,
                    "unavailable",
                    0,
                    0,
                    0,
                    0,
                    0,
                    "{\"reason\":\"not collected in server fact snapshot\"}");
        var maps = counts.getOrDefault("data_map", new int[3]);
        row(
                "capabilities",
                "data_maps",
                maps[1] + maps[2] > 0 ? "partial" : "ok",
                1,
                maps[0],
                maps[0],
                maps[1],
                maps[2],
                "{\"scope\":\"registered DataMapType runtime entries\"}");
        row(
                "capabilities",
                "fuel",
                fuelFailures > 0 ? "partial" : "ok",
                1,
                counts.get("item")[0],
                counts.get("item")[0],
                fuelFailures,
                0,
                "{\"scope\":\"default stacks; smelting/blasting/smoking; see per-item"
                    + " observations\"}");
        var result = List.copyOf(rows);
        rows.clear();
        return result;
    }
}
