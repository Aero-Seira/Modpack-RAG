package io.github.aeroseira.modpack_rag.export;

import io.github.aeroseira.modpack_rag.db.*;
import java.io.*;
import java.nio.file.*;
import java.sql.*;
import java.util.*;

/** Runs the real detached formatter and JDBC batching without loading Minecraft. */
public final class CapturedBatchProbe {
    private static void require(boolean condition,String message){if(!condition)throw new AssertionError(message);}
    public static void main(String[] args)throws Exception{
        Path file=Path.of(args[0]);Files.createDirectories(file.getParent());
        final boolean[] closed={false};
        var number=new java.util.concurrent.atomic.AtomicInteger(0);
        var attributes=new LinkedHashMap<String,Object>();attributes.put("count",number);attributes.put("nested",new ArrayList<>(List.of("before")));
        Object detached=CapturedBatch.json(attributes);number.set(99);((List<String>)attributes.get("nested")).set(0,"after");
        boolean invalidRejected=false;try{CapturedBatch.json(new com.google.gson.JsonPrimitive(Double.NaN));}catch(IllegalArgumentException expected){invalidRejected=true;}require(invalidRejected,"Invalid JSON escaped the producer's object diagnostic boundary");
        var input=new ByteArrayInputStream("{\"x\":1}".getBytes(java.nio.charset.StandardCharsets.UTF_8)){
            public synchronized byte[] readAllBytes(){require(Thread.currentThread().getName().equals("probe-writer"),"Resource read ran on producer");return super.readAllBytes();}
            public void close()throws IOException{closed[0]=true;super.close();}
        };
        var failed=new InputStream(){public int read()throws IOException{throw new IOException("injected read failure");}};
        List<CapturedBatch.Row> rows=new ArrayList<>();
        rows.add(new CapturedBatch.Row("objects",new Object[]{"item","demo:item","demo",null,"ok",detached}));
        rows.add(new CapturedBatch.Row("objects",new Object[]{"recipe","demo:failed","demo",null,"ok","{}"}));
        List<CapturedBatch.ResourceRead> resources=List.of(new CapturedBatch.ResourceRead(input,"item","demo:item","","demo:item.json","probe",1),new CapturedBatch.ResourceRead(failed,"recipe","demo:failed","","demo:failed.json","probe",2));
        CapturedBatch batch=new CapturedBatch(rows,resources,true);
        var metrics=new CapturedBatch.Metrics();
        try(SnapshotDatabase db=new SnapshotDatabase(file)){
            Thread writer=new Thread(()->{try(batch){batch.writeTo(db,metrics);}catch(Exception e){throw new RuntimeException(e);}},"probe-writer");
            final Throwable[] failure={null};writer.setUncaughtExceptionHandler((t,e)->failure[0]=e);writer.start();writer.join();if(failure[0]!=null)throw new AssertionError(failure[0]);
            for(int i=0;i<5000;i++)db.row("objects","item","demo:bulk_"+i,"demo",null,"ok","{}");
            for(String kind:List.of("item","block","fluid","entity","recipe","loot_table")){int n=kind.equals("item")?5001:kind.equals("recipe")?1:0;db.row("capabilities",kind,"ok",1,n,n,0,0,"{}");}
            db.markResourceFailures(metrics.resourceFailures);db.finish();
            var stats=db.stats();require(((Number)stats.get("prepared_statements")).intValue()==6,"Statements should be reused per table");require(((Number)stats.get("execute_batches")).longValue()<50,"Insert batches were not bounded/reused");
        }
        Class.forName("org.sqlite.JDBC");try(Connection c=DriverManager.getConnection("jdbc:sqlite:"+file);Statement s=c.createStatement()){
            try(ResultSet r=s.executeQuery("SELECT attributes_json FROM objects WHERE id='demo:item'")){require(r.next(),"Item missing");String json=r.getString(1);require(json.contains("before")&&json.contains("\"count\":0")&&!json.contains("after"),"Producer mutation changed detached data");}
            try(ResultSet r=s.executeQuery("SELECT status FROM objects WHERE id='demo:failed'")){require(r.next()&&r.getString(1).equals("partial"),"IO failure lost object/diagnostic status");}
            try(ResultSet r=s.executeQuery("SELECT partial FROM capabilities WHERE domain='recipe'")){require(r.next()&&r.getInt(1)==1,"IO failure coverage was not reconciled");}
            try(ResultSet r=s.executeQuery("PRAGMA integrity_check")){require(r.next()&&r.getString(1).equals("ok"),"Integrity check failed");}
        }
        require(closed[0],"Transferred stream leaked");
        final boolean[] queuedClosed={false};var queued=new CapturedBatch(List.of(),List.of(new CapturedBatch.ResourceRead(new ByteArrayInputStream(new byte[0]){public void close(){queuedClosed[0]=true;}},"item","demo:unused","","","",3)),false);queued.close();require(queuedClosed[0],"Cancelled queued stream leaked");
        System.out.println("{\"status\":\"passed\",\"rows\":5002,\"checks\":[\"detached values\",\"background IO\",\"statement reuse\",\"bounded batches\",\"resource failure coverage\",\"resource cleanup\"]}");
    }
}
