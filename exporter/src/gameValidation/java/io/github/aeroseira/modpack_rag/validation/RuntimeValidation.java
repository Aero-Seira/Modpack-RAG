package io.github.aeroseira.modpack_rag.validation;

import com.google.gson.GsonBuilder;
import io.github.aeroseira.modpack_rag.db.SnapshotPublisher;
import io.github.aeroseira.modpack_rag.export.ExporterService;
import net.minecraft.gametest.framework.*;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.item.*;
import net.minecraft.world.item.crafting.*;
import net.minecraft.world.level.storage.LevelResource;
import net.neoforged.neoforge.gametest.*;

import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Supplier;

@GameTestHolder("modpack_rag_validation")
@PrefixGameTestTemplate(false)
@net.neoforged.fml.common.Mod("modpack_rag_validation")
public final class RuntimeValidation {
    static final List<Long> TICKS=Collections.synchronizedList(new ArrayList<>());
    public RuntimeValidation(){
        if(Boolean.getBoolean("modpack.rag.validation.normal"))net.neoforged.neoforge.common.NeoForge.EVENT_BUS.register(this);
    }
    @net.neoforged.bus.api.SubscribeEvent
    public void tick(net.neoforged.neoforge.event.tick.ServerTickEvent.Post event){
        TICKS.add(System.nanoTime());
        PEAK_HEAP.accumulateAndGet(Runtime.getRuntime().totalMemory()-Runtime.getRuntime().freeMemory(),Math::max);
    }
    @net.neoforged.bus.api.SubscribeEvent
    public void started(net.neoforged.neoforge.event.server.ServerStartedEvent event){
        MinecraftServer server=event.getServer();
        CompletableFuture.runAsync(()->{try{Thread.sleep(1500);}catch(InterruptedException e){throw new CompletionException(e);}})
            .thenCompose(ignored->run(server)).whenComplete((ignored,error)->{
                try{if(error!=null)save(server.getServerDirectory().resolve("runtime-validation-error.json"),Map.of("status","failed","error",error.toString()));}
                catch(Exception e){System.err.println("Validation failure report could not be written: "+e);}
                finally{server.halt(false);if(Boolean.getBoolean("modpack.rag.validation.client"))net.minecraft.client.Minecraft.getInstance().execute(()->net.minecraft.client.Minecraft.getInstance().stop());}
            });
    }
    static final java.util.concurrent.atomic.AtomicLong PEAK_HEAP=new java.util.concurrent.atomic.AtomicLong();
    static <T> T game(MinecraftServer server,Supplier<T> action)throws Exception{
        return server.submit(action).get(90,TimeUnit.SECONDS);
    }
    static void save(Path file,Object value)throws Exception{Files.writeString(file,new GsonBuilder().setPrettyPrinting().create().toJson(value));}
    static Path capture(MinecraftServer server)throws Exception{
        return game(server,()->ExporterService.get().start(server,message->{})).get(180,TimeUnit.SECONDS);
    }
    static void reload(MinecraftServer server,List<String> packs)throws Exception{
        game(server,()->server.reloadResources(packs)).get(120,TimeUnit.SECONDS);
    }
    static void checkRecipe(MinecraftServer server,Item input,Item rejected,Item output,int count)throws Exception{
        game(server,()->{
            var holder=server.getRecipeManager().byKey(ResourceLocation.parse("modpack_rag_validation:reversible")).orElseThrow();
            var recipe=(CraftingRecipe)holder.value();
            var accepted=CraftingInput.of(1,1,List.of(new ItemStack(input)));
            if(!recipe.matches(accepted,server.overworld())||recipe.matches(CraftingInput.of(1,1,List.of(new ItemStack(rejected))),server.overworld()))throw new AssertionError("Runtime tag matching differs");
            var assembled=recipe.assemble(accepted,server.registryAccess());
            if(!assembled.is(output)||assembled.getCount()!=count)throw new AssertionError("Runtime assemble differs");
            return true;
        });
    }
    static void captureOnce(MinecraftServer server,Path root)throws Exception{
        String requestPath=System.getProperty("modpack.rag.validation.request","");
        var request=requestPath.isBlank()?new com.google.gson.JsonObject():com.google.gson.JsonParser.parseString(Files.readString(Path.of(requestPath))).getAsJsonObject();
        if(request.has("enable_packs")||request.has("disable_packs")){
            var selected=game(server,()->{server.getPackRepository().reload();return new ArrayList<>(server.getPackRepository().getSelectedIds());});
            if(request.has("disable_packs"))for(var value:request.getAsJsonArray("disable_packs"))selected.remove(value.getAsString());
            if(request.has("enable_packs"))for(var value:request.getAsJsonArray("enable_packs"))if(!selected.contains(value.getAsString()))selected.add(value.getAsString());
            reload(server,selected);
        }
        List<Map<String,Object>> checks=new ArrayList<>();
        if(request.has("crafting_checks"))for(var value:request.getAsJsonArray("crafting_checks")){
            var check=value.getAsJsonObject();
            checks.add(game(server,()->{
                String id=check.get("recipe").getAsString();
                var recipe=server.getRecipeManager().byKey(ResourceLocation.parse(id)).orElseThrow().value();
                if(!(recipe instanceof CraftingRecipe crafting))throw new IllegalArgumentException("Not a crafting recipe: "+id);
                int width=check.get("width").getAsInt(),height=check.get("height").getAsInt();
                List<ItemStack> stacks=new ArrayList<>();
                for(var item:check.getAsJsonArray("items"))stacks.add(item.isJsonNull()?ItemStack.EMPTY:new ItemStack(BuiltInRegistries.ITEM.getOptional(ResourceLocation.parse(item.getAsString())).orElseThrow()));
                if(stacks.size()!=width*height)throw new IllegalArgumentException("Crafting grid size mismatch");
                var input=CraftingInput.of(width,height,stacks);boolean matches=crafting.matches(input,server.overworld());
                ItemStack result=matches?crafting.assemble(input,server.registryAccess()):ItemStack.EMPTY;
                String output=BuiltInRegistries.ITEM.getKey(result.getItem()).toString();int count=result.getCount();
                boolean passed=matches&&output.equals(check.get("expected_item").getAsString())&&count==check.get("expected_count").getAsInt();
                return Map.<String,Object>of("recipe",id,"matches",matches,"assembled_item",output,"assembled_count",count,"passed",passed);
            }));
        }
        Path file=capture(server);
        var publication=com.google.gson.JsonParser.parseString(Files.readString(file.resolveSibling("publication.json")));
        var worldgen=game(server,()->server.registryAccess().registries()
            .filter(entry->{String id=entry.key().location().toString();return id.startsWith("minecraft:worldgen/")||java.util.Set.of("minecraft:dimension_type","minecraft:dimension","neoforge:biome_modifier","neoforge:structure_modifier").contains(id);})
            .collect(java.util.stream.Collectors.toMap(entry->entry.key().location().toString(),entry->entry.value().size(),(a,b)->a,java.util.TreeMap::new)));
        save(root.resolve("capture-report.json"),Map.of("status",checks.stream().allMatch(c->Boolean.TRUE.equals(c.get("passed")))?"passed":"failed","snapshot",file.toAbsolutePath().toString(),"publication",publication,"game_checks",checks,"worldgen_enumeration",worldgen,"collector_jar_sha256",SnapshotPublisher.sha256(root.resolve("mods/collector-under-test.jar"))));
    }
    @GameTest(template="empty",timeoutTicks=24000)
    public static void captureReloadCompare(GameTestHelper helper){
        MinecraftServer server=helper.getLevel().getServer();
        CompletableFuture<Void> result=run(server);
        helper.onEachTick(()->{
            // GameTestServer runs unbounded ticks; pace it so background IO can complete.
            java.util.concurrent.locks.LockSupport.parkNanos(5000000);
            PEAK_HEAP.accumulateAndGet(Runtime.getRuntime().totalMemory()-Runtime.getRuntime().freeMemory(),Math::max);
            if(result.isDone()){try{result.join();helper.succeed();}catch(Throwable error){helper.fail(error.toString());}}
        });
    }
    static CompletableFuture<Void> run(MinecraftServer server){
        return CompletableFuture.runAsync(()->{
            Path root=server.getServerDirectory();Path pack=server.getWorldPath(LevelResource.DATAPACK_DIR).resolve("modpack-rag-validation");
            List<String> originalPacks=new ArrayList<>();
            try{
                if(System.getProperty("modpack.rag.validation.scenario","full").equals("capture")){
                    captureOnce(server,root);return;
                }
                if(System.getProperty("modpack.rag.validation.scenario","full").equals("stop")){
                    String previous=Files.readString(root.resolve("modpack-rag/latest.json"));
                    save(root.resolve("stop-before.json"),Map.of("latest",previous));
                    game(server,()->{ExporterService.get().start(server,m->{});return true;});
                    Thread.sleep(150);
                    game(server,()->{server.halt(false);return true;});return;
                }
                originalPacks.addAll(game(server,()->new ArrayList<>(server.getPackRepository().getSelectedIds())));
                Files.createDirectories(pack.resolve("data/modpack_rag_validation/recipe"));Files.createDirectories(pack.resolve("data/modpack_rag_validation/tags/item"));
                Files.writeString(pack.resolve("pack.mcmeta"),"{\"pack\":{\"pack_format\":48,\"description\":\"Isolated runtime validation\"}}");
                Path recipe=pack.resolve("data/modpack_rag_validation/recipe/reversible.json"),tag=pack.resolve("data/modpack_rag_validation/tags/item/input.json");
                Files.writeString(recipe,"{\"type\":\"minecraft:crafting_shapeless\",\"ingredients\":[{\"tag\":\"modpack_rag_validation:input\"}],\"result\":{\"id\":\"minecraft:iron_ingot\",\"count\":1}}");
                Files.writeString(tag,"{\"values\":[\"minecraft:iron_ingot\"]}");
                game(server,()->{server.getPackRepository().reload();return true;});
                var selected=new ArrayList<>(originalPacks);selected.add("file/modpack-rag-validation");reload(server,selected);
                checkRecipe(server,Items.IRON_INGOT,Items.GOLD_INGOT,Items.IRON_INGOT,1);
                var enumeration=game(server,()->Map.of("item",BuiltInRegistries.ITEM.size(),"block",BuiltInRegistries.BLOCK.size(),"fluid",BuiltInRegistries.FLUID.size(),"entity",BuiltInRegistries.ENTITY_TYPE.size(),"recipe",server.getRecipeManager().getRecipes().size(),"loot_table",server.reloadableRegistries().getKeys(Registries.LOOT_TABLE).size()));
                save(root.resolve("change-inputs.json"),Map.of("original_existed",false,"A_recipe",Files.readString(recipe),"A_tag",Files.readString(tag),"A_recipe_sha256",SnapshotPublisher.sha256(recipe),"A_tag_sha256",SnapshotPublisher.sha256(tag)));
                List<Map<String,Object>> rounds=new ArrayList<>();List<String> snapshots=new ArrayList<>();
                for(int i=0;i<4;i++){
                    long begin=System.nanoTime();Path file=capture(server);snapshots.add(file.toAbsolutePath().toString());
                    rounds.add(Map.of("snapshot",file.toAbsolutePath().toString(),"elapsed_ms",(System.nanoTime()-begin)/1e6,"heap_used_bytes",Runtime.getRuntime().totalMemory()-Runtime.getRuntime().freeMemory(),"average_tick_ns",game(server,server::getAverageTickTimeNanos)));
                }
                Path a=Path.of(snapshots.get(0));
                Files.writeString(recipe,"{\"type\":\"minecraft:crafting_shapeless\",\"ingredients\":[{\"tag\":\"modpack_rag_validation:input\"}],\"result\":{\"id\":\"minecraft:diamond\",\"count\":2}}");
                Files.writeString(tag,"{\"values\":[\"minecraft:gold_ingot\"]}");reload(server,selected);
                checkRecipe(server,Items.GOLD_INGOT,Items.IRON_INGOT,Items.DIAMOND,2);
                save(root.resolve("change-after.json"),Map.of("B_recipe",Files.readString(recipe),"B_tag",Files.readString(tag),"B_recipe_sha256",SnapshotPublisher.sha256(recipe),"B_tag_sha256",SnapshotPublisher.sha256(tag)));
                Path b=capture(server);String previous=Files.readString(root.resolve("modpack-rag/latest.json"));
                var interrupted=game(server,()->ExporterService.get().start(server,m->{}));
                long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);
                while(!ExporterService.get().phase().equals("capture")){
                    if(interrupted.isDone()||System.nanoTime()>deadline)throw new AssertionError("Capture never reached observation phase");
                    Thread.sleep(5);
                }
                Thread.sleep(100);
                if(interrupted.isDone())throw new AssertionError("Capture ended before reload injection");
                // Force an actual resource reload while the capture is active.
                reload(server,selected);
                boolean cancelled=false;try{interrupted.get(180,TimeUnit.SECONDS);}catch(ExecutionException | CancellationException expected){cancelled=true;}
                if(!cancelled||!previous.equals(Files.readString(root.resolve("modpack-rag/latest.json"))))throw new AssertionError("Reload published mixed snapshot");
                Files.delete(recipe);Files.delete(tag);reload(server,originalPacks);
                game(server,()->{if(server.getRecipeManager().byKey(ResourceLocation.parse("modpack_rag_validation:reversible")).isPresent())throw new AssertionError("Test recipe not restored");return true;});
                Path restored=capture(server);
                Map<String,Object> report=new LinkedHashMap<>();
                report.put("status","passed");report.put("before",a.toAbsolutePath().toString());report.put("after",b.toAbsolutePath().toString());report.put("restored",restored.toAbsolutePath().toString());report.put("rounds",rounds);report.put("same_fact_snapshots",snapshots);report.put("peak_sampled_heap_bytes",PEAK_HEAP.get());report.put("tick_mode",Boolean.getBoolean("modpack.rag.validation.normal")?"dedicated-server-20tps":"gametest-paced");
                List<Long> ticks; synchronized(TICKS){ticks=List.copyOf(TICKS);}
                report.put("tick_intervals_ms",java.util.stream.IntStream.range(1,ticks.size()).mapToObj(i->(ticks.get(i)-ticks.get(i-1))/1e6).toList());
                report.put("observed_tps",ticks.size()>1?(ticks.size()-1)*1e9/(ticks.getLast()-ticks.getFirst()):0);
                report.put("tick_pacing_ns",Boolean.getBoolean("modpack.rag.validation.normal")?0:5000000);report.put("runtime_enumeration",enumeration);report.put("collector_jar_sha256",SnapshotPublisher.sha256(root.resolve("mods/collector-under-test.jar")));
                report.put("game_checks",List.of("A recipe matches iron and assembles iron x1","B recipe matches gold, rejects iron and assembles diamond x2","reload cancelled capture and preserved pointer","test datapack restored"));
                save(root.resolve("runtime-validation.json"),report);
            }catch(Throwable error){throw new CompletionException(error);}
            finally{
                if(!originalPacks.isEmpty())try{
                    reload(server,originalPacks);
                    if(Files.exists(pack))try(var paths=Files.walk(pack)){for(Path p:paths.sorted(Comparator.reverseOrder()).toList())Files.delete(p);}
                }catch(Exception cleanup){throw new CompletionException(cleanup);}
            }
        });
    }

}
