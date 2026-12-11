package app.vicefm.player;

import android.content.Context;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

import org.json.JSONArray;
import org.json.JSONObject;

final class CatalogUpdate {
    static boolean update(Context ctx) throws Exception {
        byte[] raw = fetch(Catalog.INDEX, 1_000_000);
        String key = Catalog.digest(raw);
        File previous = Catalog.activeFolder(ctx);
        if (previous != null && key.equals(previous.getName())) return false;
        JSONObject clean = Catalog.json(raw);
        if (!"vicefm.media/1".equals(clean.getString("format"))) throw new IllegalArgumentException("清单格式不兼容");
        JSONArray rows = clean.getJSONArray("stations");
        JSONArray original = Catalog.bundled(ctx).getJSONArray("stations");
        if (rows.length() != original.length()) throw new IllegalArgumentException("频道目录不完整");
        Set<String> bundledAssets = new HashSet<>();
        File root = new File(ctx.getFilesDir(),"catalog");
        root.mkdirs();
        File staging = new File(root,"pending-"+UUID.randomUUID());
        if (!staging.mkdir()) throw new IllegalStateException("无法建立更新暂存目录");
        try {
            for (int i=0;i<rows.length();i++) {
                JSONObject row = rows.getJSONObject(i);
                JSONObject originalRow = original.getJSONObject(i);
                if (!new Catalog.Station(row).id.equals(originalRow.getString("id"))) {
                    throw new IllegalArgumentException("频道顺序与 APK 不兼容");
                }
                visit(originalRow,(node,property,sha) ->
                    bundledAssets.add(Catalog.mediaPath(node.getString(property),sha)));
            }
            for (int i=0;i<rows.length();i++) {
                visit(rows.getJSONObject(i),(node,property,sha) -> {
                    String address=node.getString(property);
                    String path=Catalog.mediaPath(address,sha);
                    if (bundledAssets.contains(path)) {
                        node.put(property,Catalog.ORIGIN + "/" + path);
                        return;
                    }
                    File target = new File(staging,path);
                    if (!target.exists()) {
                        byte[] data=fetch(address,Catalog.MAX_ASSET);
                        if (!Catalog.digest(data).equals(path.split("/")[2])) throw new IllegalArgumentException("配套资源校验失败");
                        write(target,data);
                    }
                    node.put(property,"./"+path);
                });
            }
            write(new File(staging,"online.json"),raw);
            write(new File(staging,"manifest.json"),clean.toString().getBytes(StandardCharsets.UTF_8));
            File finalDir = new File(root,key);
            if (!finalDir.exists() && !staging.renameTo(finalDir)) throw new IllegalStateException("无法切换清单");
            if (!ctx.getSharedPreferences(Catalog.PREFS,0).edit().putString("catalog",key).commit()) {
                throw new IllegalStateException("无法保存清单版本");
            }
            return true;
        } finally {
            remove(staging);
        }
    }

    private interface Rewrite {
        void asset(JSONObject node,String field,String digest) throws Exception;
    }
    private static void visit(JSONObject row,Rewrite r) throws Exception {
        JSONObject art = row.getJSONObject("artwork");
        for (String key : new String[]{"poster","logo"}) {
            String path = Catalog.mediaPath(art.getString(key),null);
            if (!path.startsWith("media/artwork/") && !path.startsWith("media/logos/")) throw new IllegalArgumentException("无效美术资源");
            r.asset(art,key,null);
        }
        JSONObject rec = row.getJSONObject("recording");
        JSONObject tracks = rec.getJSONObject("tracks");
        sidecar(rec,tracks,"tracklists",r);
        JSONObject captions = rec.getJSONObject("captions");
        java.util.Iterator<String> keys = captions.keys();
        while (keys.hasNext()) {
            String role = keys.next();
            if (!role.matches("lyrics|dj|ads|program")) throw new IllegalArgumentException("无效字幕分类");
            sidecar(rec,captions.getJSONObject(role),"subtitles",r);
        }
    }

    private static void sidecar(JSONObject rec,JSONObject item,String folder,Rewrite r) throws Exception {
        String sha = item.getString("sha256");
        if (!rec.getString("id").equals(item.getString("recordingId")) ||
                !Catalog.mediaPath(item.getString("url"),sha).startsWith("media/"+folder+"/")) {
            throw new IllegalArgumentException("字幕或节目单与录音版本不符");
        }
        r.asset(item,"url",sha);
    }

    private static byte[] fetch(String url,int limit) throws Exception {
        HttpURLConnection con = Catalog.connection(url);
        try {
            if (con.getResponseCode()!=200) throw new IllegalStateException("更新资源暂时不可用");
            return Catalog.read(con.getInputStream(),limit);
        } finally { con.disconnect(); }
    }

    private static void write(File file,byte[] data) throws Exception {
        file.getParentFile().mkdirs();
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(data);
            out.getFD().sync();
        }
    }
    private static void remove(File folder) {
        File[] files = folder.listFiles();
        if (files != null) for (File file:files) remove(file);
        folder.delete();
    }
}
