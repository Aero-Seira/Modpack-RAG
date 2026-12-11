import io.github.aeroseira.modpack_rag.db.*;
import java.nio.file.*;
import java.util.*;

/** Tests the production writer/publisher and recovery after injected failures. */
public final class PublisherProbe {
    static Path capture(Path root, String fault) throws Exception {
        String uuid=UUID.randomUUID().toString();Path temp=SnapshotPublisher.temporary(root,uuid);
        try {
            System.setProperty("modpack.rag.failAt",fault);
            try(SnapshotDatabase db=new SnapshotDatabase(temp.resolve("snapshot.sqlite"))) {
                Map<String,String> manifest=new HashMap<>();for(String key:List.of("session_uuid","started_at","finished_at","minecraft_version","neoforge_version","exporter_version","environment","resource_generation","consistency_scope","enabled_packs","resource_body_digest_status"))manifest.put(key,"probe");manifest.putAll(Map.of("format",SnapshotSchema.FORMAT,"format_version","1","capture_uuid",uuid,"session_uuid",UUID.randomUUID().toString(),"started_at","2026-11-06T00:00:00Z","finished_at","2026-11-06T00:00:01Z","enabled_packs","[]","minecraft_version","1.21.1"));db.manifest(manifest);
                db.row("expressions","recipe","demo:failed","runtime_codec","","probe","failed",null,null);
                db.row("objects","recipe","demo:failed","demo",null,"failed","{}");
                db.row("recipes","demo:failed","demo:unknown","demo:unknown","failed",null,null,null);
                db.row("capabilities","recipe","partial",1,1,1,1,0,"{}");
                for(String kind:List.of("item","block","fluid","entity","loot_table"))db.row("capabilities",kind,"ok",1,0,0,0,0,"{}");
                db.finish();
            }
            Runnable check=()->{if(fault.equals("reload")||fault.equals("interrupt"))throw new java.util.concurrent.CancellationException(fault);};
            return SnapshotPublisher.publish(root,temp,uuid,check);
        }finally{System.clearProperty("modpack.rag.failAt");SnapshotPublisher.cleanup(temp);}
    }
    public static void main(String[] args) throws Exception {
        Path root=Path.of(args[0]);Files.createDirectories(root);
        Path first=capture(root,"");String pointer=Files.readString(root.resolve("latest.json"));String hash=SnapshotPublisher.sha256(first);
        for(String fault:List.of("checkpoint","validate","publish","pointer","reload","interrupt")) {
            boolean rejected=false;try{capture(root,fault);}catch(Exception expected){rejected=true;}
            if(!rejected||!pointer.equals(Files.readString(root.resolve("latest.json")))||!hash.equals(SnapshotPublisher.sha256(first)))throw new AssertionError(fault);
            SnapshotDatabase.validate(first);
        }
        Path second=capture(root,"");if(first.equals(second)||!Files.exists(first))throw new AssertionError("Snapshot overwritten");
        try{System.setProperty("modpack.rag.failAt","supplement");SnapshotPublisher.fail("supplement");}catch(Exception expected){}finally{System.clearProperty("modpack.rag.failAt");}
        SnapshotDatabase.validate(first);SnapshotDatabase.validate(second);
        System.out.println("{\"status\":\"passed\",\"cases\":8,\"first\":\""+first+"\"}");
    }
}
