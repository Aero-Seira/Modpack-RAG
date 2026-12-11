package io.github.aeroseira.modpack_rag.client;

import com.google.gson.Gson;
import net.minecraft.client.Minecraft;
import net.minecraft.client.resources.language.ClientLanguage;
import net.minecraft.locale.Language;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.packs.PackResources;
import net.minecraft.server.packs.PackType;
import net.minecraft.server.packs.resources.MultiPackResourceManager;
import net.minecraft.server.packs.resources.ResourceManager;
import net.neoforged.fml.ModList;
import net.neoforged.fml.i18n.I18nManager;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.stream.Collectors;

/** Client-thread capture. Separate resource managers preserve pack filtering and overlays. */
final class LanguageCapture {
    private LanguageCapture() {}

    static Map<String, Object> capture(Minecraft client, Set<String> keys, String snapshot) throws Exception {
        String active = client.getLanguageManager().getSelected();
        Language observed = Language.getInstance();
        ResourceManager effective = client.getResourceManager();
        List<PackResources> loaded = effective.listPacks().toList();
        var languages = new TreeSet<>(List.of("en_us", "zh_cn", active));
        // These identities come from the installed mod list, not namespace guesses on language keys.
        var baseIds = new LinkedHashSet<String>();
        baseIds.add("vanilla");
        for (var file : ModList.get().getModFiles()) {
            if (file.requiredLanguageLoaders().stream().anyMatch(l -> l.languageName().equals("minecraft"))) continue;
            baseIds.add("mod/" + file.getMods().stream().map(m -> m.getModId()).collect(Collectors.joining(",")));
        }
        var basePacks = new ArrayList<PackResources>();
        try {
            for (String id : baseIds) {
                var pack = client.getResourcePackRepository().getPack(id);
                if (pack == null) throw new IllegalStateException("Base resource pack unavailable: " + id);
                basePacks.add(pack.open());
            }
        } catch (Exception error) {
            basePacks.forEach(PackResources::close);
            throw error;
        }
        try (var baseline = new MultiPackResourceManager(PackType.CLIENT_RESOURCES, basePacks)) {
            var resources = new TreeMap<String, Object>();
            var defaults = view(baseline, languages, keys, null, null, resources);
            var actual = view(effective, languages, keys, active, observed, resources);
            if (Language.getInstance() != observed || !active.equals(client.getLanguageManager().getSelected()) ||
                !effective.listPacks().toList().equals(loaded))
                throw new IllegalStateException("Client resources changed during language capture; retry");
            var context = new LinkedHashMap<String, Object>();
            context.put("side", "client");
            context.put("language", active);
            context.put("languages", languages);
            context.put("captured_at", Instant.now().toString());
            context.put("default_packs", packContext(basePacks));
            context.put("effective_packs", packContext(loaded));
            context.put("default_policy", "vanilla_then_installed_mod_base_resources_v1");
            context.put("resource_body_sha256", digest(new Gson().toJson(resources).getBytes(StandardCharsets.UTF_8)));
            return Map.of("format", "modpack-rag.supplement", "version", 2,
                    "snapshot_sha256", snapshot, "context", context,
                    "translations", Map.of("default", defaults, "effective", actual),
                    "resources", resources, "icons", Map.of());
        }
    }

    private static List<Map<String, Object>> packContext(List<PackResources> packs) {
        var result = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < packs.size(); i++) result.add(Map.of(
                "id", packs.get(i).packId(), "priority", i,
                "implementation", packs.get(i).getClass().getName()));
        return result;
    }

    private static Map<String, Object> view(ResourceManager manager, Set<String> languages, Set<String> keys,
            String active, Language observed, Map<String, Object> resources) throws Exception {
        var result = new TreeMap<String, Object>();
        for (String code : languages) {
            List<String> order = code.equals("en_us") ? List.of(code) : List.of("en_us", code);
            var chains = new HashMap<String, List<Map<String, Object>>>();
            for (String language : order) {
                for (var entry : I18nManager.loadTranslations(language).entrySet()) {
                    if (keys.contains(entry.getKey())) chains.computeIfAbsent(entry.getKey(), k -> new ArrayList<>())
                            .add(Map.of("language", language, "text", entry.getValue(), "origin", "loader"));
                }
                // Match ClientLanguage's namespace and stack iteration, including cross-namespace keys.
                for (String namespace : manager.getNamespaces()) {
                    var location = ResourceLocation.fromNamespaceAndPath(namespace, "lang/" + language + ".json");
                    for (var resource : manager.getResourceStack(location)) {
                        byte[] body;
                        try (var input = resource.open()) { body = input.readAllBytes(); }
                        String contentHash = digest(body);
                        String resourceId = digest((resource.sourcePackId() + "\n" + location + "\n" + contentHash)
                                .getBytes(StandardCharsets.UTF_8));
                        // Canonical field order keeps the aggregate digest stable across JVM launches.
                        resources.put(resourceId, new TreeMap<>(Map.of("pack", resource.sourcePackId(), "location", location.toString(),
                                "sha256", contentHash)));
                        var values = new HashMap<String, String>();
                        Language.loadFromJson(new ByteArrayInputStream(body), values::put);
                        for (var entry : values.entrySet()) {
                            if (keys.contains(entry.getKey())) chains.computeIfAbsent(entry.getKey(), k -> new ArrayList<>())
                                    .add(Map.of("language", language, "text", entry.getValue(), "resource", resourceId));
                        }
                    }
                }
            }
            Language resolved = code.equals(active) ? observed : ClientLanguage.loadFrom(manager, order, false);
            var entries = new TreeMap<String, Object>();
            for (String key : keys) {
                if (!resolved.has(key)) continue;
                String text = resolved.getOrDefault(key);
                var chain = chains.getOrDefault(key, List.of());
                Map<String, Object> winner = chain.isEmpty() ? Map.of() : chain.getLast();
                boolean matched = text.equals(winner.get("text"));
                var entry = new LinkedHashMap<String, Object>();
                entry.put("text", text);
                entry.put("language", matched ? winner.get("language") : null);
                entry.put("fallback", matched ? !code.equals(winner.get("language")) : null);
                entry.put("source", matched ? winner : null);
                entry.put("provenance", matched ? "resource_resolution" : "client_observation");
                entry.put("acquisition", code.equals(active) ? "Language.getInstance" : "ClientLanguage.loadFrom");
                entry.put("contributions", chain);
                entries.put(key, entry);
            }
            result.put(code, entries);
        }
        return result;
    }

    private static String digest(byte[] body) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(body));
    }
}
