package app.vicefm.player;

import android.content.Context;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.URL;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;

final class Catalog {
    static final String HOST = "media.vicefm.dpdns.org";
    static final String INDEX = "https://vicefm.dpdns.org/media-manifest.json";
    static final String ORIGIN = "https://localhost";
    static final String PREFS = "vicefm_android";
    static final int MAX_ASSET = 12 * 1024 * 1024;

    static final class Station {
        final String id, name, url, sha, mime, recording;
        final long bytes, duration;
        Station(JSONObject row) throws Exception {
            id = row.getString("id");
            name = row.getString("name");
            JSONObject rec = row.getJSONObject("recording");
            recording = rec.getString("id");
            duration = Math.round(rec.getDouble("duration") * 1000);
            JSONArray variants = rec.getJSONArray("variants");
            if (variants.length() != 1) throw new IllegalArgumentException("Unsupported recording variants");
            JSONObject variant = variants.getJSONObject(0);
            url = variant.getString("url");
            sha = variant.getString("sha256");
            mime = variant.getString("mime");
            bytes = variant.getLong("bytes");
            String path = mediaPath(url, sha);
            if (!id.matches("[a-z0-9-]{1,60}") || name.isEmpty() || duration <= 0 || duration > 604800000 ||
                bytes <= 0 || bytes > 1_000_000_000 || !path.startsWith("media/audio/") ||
                !("audio/ogg".equals(mime) && path.endsWith(".opus"))) {
                throw new IllegalArgumentException("Unsupported recording");
            }
        }
    }

    static String mediaPath(String address, String digest) {
        Uri uri = Uri.parse(address);
        String path = uri.getEncodedPath();
        if (!"https".equals(uri.getScheme()) || !HOST.equals(uri.getEncodedAuthority()) ||
                uri.getEncodedQuery() != null || uri.getFragment() != null || path == null ||
                !path.matches("/media/[a-z]+/[a-f0-9]{64}/[a-zA-Z0-9_.-]+")) {
            throw new IllegalArgumentException("Unknown media origin or path");
        }
        String[] parts = path.split("/");
        if (parts[4].equals(".") || parts[4].equals("..") || (digest != null && !digest.equals(parts[3]))) {
            throw new IllegalArgumentException("Media hash mismatch");
        }
        return path.substring(1);
    }

    static HttpURLConnection connection(String url) throws Exception {
        HttpURLConnection result = (HttpURLConnection) new URL(url).openConnection();
        result.setConnectTimeout(15000);
        result.setReadTimeout(20000);
        result.setInstanceFollowRedirects(false);
        result.setRequestProperty("Accept-Encoding", "identity");
        return result;
    }

    static byte[] read(InputStream input, int limit) throws Exception {
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[32768];
            int n;
            while ((n = in.read(buf)) != -1) {
                if (out.size() > limit - n) throw new IllegalArgumentException("Resource too large");
                out.write(buf,0,n);
            }
            return out.toByteArray();
        }
    }

    static JSONObject json(byte[] data) throws Exception {
        return new JSONObject(new String(data, StandardCharsets.UTF_8));
    }
    static JSONObject bundled(Context ctx) throws Exception {
        return json(read(ctx.getAssets().open("public/online-manifest.json"), 1_000_000));
    }
    static File activeFolder(Context ctx) {
        String key = ctx.getSharedPreferences(PREFS,0).getString("catalog", "");
        if (!key.matches("[a-f0-9]{64}")) return null;
        File directory = new File(ctx.getFilesDir(), "catalog/" + key);
        return new File(directory,"manifest.json").isFile() && new File(directory,"online.json").isFile()
            ? directory : null;
    }
    static JSONObject online(Context ctx) throws Exception {
        File dir = activeFolder(ctx);
        if (dir != null) {
            try {
                return json(read(new FileInputStream(new File(dir,"online.json")), 1_000_000));
            } catch (Exception ignored) { }
        }
        return bundled(ctx);
    }
    static List<Station> stations(Context ctx) throws Exception {
        JSONArray rows = online(ctx).getJSONArray("stations");
        List<Station> result = new ArrayList<>();
        for (int i=0; i<rows.length(); i++) result.add(new Station(rows.getJSONObject(i)));
        return result;
    }
    static Station find(Context ctx, String id) throws Exception {
        for (Station s : stations(ctx)) if (s.id.equals(id)) return s;
        throw new IllegalArgumentException("Unknown station");
    }
    static String hex(byte[] bytes) {
        char[] alphabet = "0123456789abcdef".toCharArray();
        char[] result = new char[bytes.length * 2];
        for (int i=0; i<bytes.length; i++) {
            result[i*2] = alphabet[(bytes[i] & 255) >>> 4];
            result[i*2+1] = alphabet[bytes[i] & 15];
        }
        return new String(result);
    }
    static String digest(byte[] a) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(a));
    }
}
