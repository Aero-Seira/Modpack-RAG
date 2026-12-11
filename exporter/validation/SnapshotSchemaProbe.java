import io.github.aeroseira.modpack_rag.db.SnapshotSchema;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import io.github.aeroseira.modpack_rag.db.SnapshotDatabase;
import java.nio.file.Path;
import java.util.Map;

public final class SnapshotSchemaProbe {
    public static void main(String[] args) throws Exception {
        System.out.println(SnapshotSchema.VERSION);
        for (String ddl : SnapshotSchema.ddl())
            System.out.println(Base64.getEncoder().encodeToString(ddl.getBytes(StandardCharsets.UTF_8)));
        if (args.length > 0) {
            try (SnapshotDatabase db = new SnapshotDatabase(Path.of(args[0]))) {
                Map<String,String> manifest=new java.util.HashMap<>();
                for(String name:java.util.List.of("session_uuid","started_at","finished_at","minecraft_version","neoforge_version","exporter_version","environment","resource_generation","consistency_scope","enabled_packs","resource_body_digest_status"))manifest.put(name,"probe");
                manifest.put("format",SnapshotSchema.FORMAT);manifest.put("format_version","1");manifest.put("capture_uuid","00000000-0000-0000-0000-000000000001");
                manifest.put("session_uuid","00000000-0000-0000-0000-000000000003");manifest.put("started_at","2026-11-06T00:00:00Z");manifest.put("finished_at","2026-11-06T00:00:01Z");manifest.put("enabled_packs","[]");manifest.put("minecraft_version","1.21.1");
                db.manifest(manifest);
                db.row("objects", "item", "demo:java_written", "demo", null, "ok", "{}");
                for(String kind:java.util.List.of("item","block","fluid","entity","recipe","loot_table")){int count=kind.equals("item")?1:0;db.row("capabilities",kind,"ok",1,count,count,0,0,"{}");}
                db.finish();
            }
            SnapshotDatabase.validate(Path.of(args[0]));
        }
    }
}
