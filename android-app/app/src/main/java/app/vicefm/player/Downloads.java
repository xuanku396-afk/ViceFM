package app.vicefm.player;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.StatFs;
import android.os.SystemClock;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.security.MessageDigest;
import java.util.concurrent.ConcurrentHashMap;
import java.util.UUID;

final class Downloads {
    static final Object STATE = new Object();
    static final long RESERVE = 64L * 1024 * 1024;
    private static final ConcurrentHashMap<String, Object> WRITERS = new ConcurrentHashMap<>();

    static File directory(Context context) {
        File dir = new File(context.getFilesDir(), "recordings");
        dir.mkdirs();
        return dir;
    }
    static File file(Context ctx, Catalog.Station s, boolean part) {
        return new File(directory(ctx), s.id + "." + s.sha + (part ? ".part" : ".opus"));
    }
    static long available(Context ctx) {
        return new StatFs(ctx.getFilesDir().getPath()).getAvailableBytes();
    }
    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences("vicefm_downloads", 0);
    }
    static boolean complete(Context ctx, Catalog.Station s) {
        File result = file(ctx,s,false);
        return result.isFile() && result.length() == s.bytes;
    }
    static long bytes(Context ctx, Catalog.Station s) {
        return complete(ctx,s) ? s.bytes : Math.min(s.bytes, file(ctx,s,true).length());
    }
    static String state(Context ctx, Catalog.Station s) {
        return complete(ctx,s) ? "downloaded" : prefs(ctx).getString(s.sha + ".state","none");
    }
    static long usage(Context ctx, String suffix) {
        File[] files = directory(ctx).listFiles();
        long bytes = 0;
        if (files != null) for (File f : files) if (f.getName().endsWith(suffix)) bytes += f.length();
        return bytes;
    }

    static void enqueue(Context ctx, Catalog.Station s, boolean wifi) {
        synchronized (STATE) {
            if (complete(ctx, s) || "queued".equals(state(ctx,s)) || "downloading".equals(state(ctx,s))) return;
            String token = UUID.randomUUID().toString();
            OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(Transfer.class)
                .setConstraints(new Constraints.Builder()
                    .setRequiredNetworkType(wifi ? NetworkType.UNMETERED : NetworkType.CONNECTED).build())
                .setInputData(new Data.Builder().putString("station",s.id).putString("sha",s.sha)
                    .putString("token",token).putBoolean("wifi",wifi).build()).build();
            prefs(ctx).edit().putString(s.sha + ".token",token).putString(s.sha + ".state","queued").commit();
            WorkManager.getInstance(ctx).enqueueUniqueWork("recording-" + s.sha, ExistingWorkPolicy.REPLACE, request);
        }
    }

    static void stop(Context ctx, Catalog.Station s, String action) throws Exception {
        synchronized (STATE) {
            prefs(ctx).edit().remove(s.sha+".token").putString(s.sha+".state",
                action.equals("pause") ? "paused" : "none").commit();
            WorkManager.getInstance(ctx).cancelUniqueWork("recording-" + s.sha);
            File file = file(ctx,s,true);
            if (!action.equals("pause") && file.exists() && !file.delete()) throw new IOException("无法清理未下载完的录音");
            if (action.equals("delete")) {
                File[] owned = directory(ctx).listFiles((dir,name) -> name.startsWith(s.id + "."));
                if (owned != null) for (File ownedFile : owned) {
                    if (ownedFile.exists() && !ownedFile.delete()) throw new IOException("无法删除本机录音");
                }
            }
        }
    }

    static boolean connected(Context ctx, boolean wifi) {
        ConnectivityManager manager = (ConnectivityManager)ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        NetworkCapabilities caps = manager.getNetworkCapabilities(manager.getActiveNetwork());
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            && (!wifi || caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI));
    }

    public static final class Transfer extends Worker {
        private String token;
        private SharedPreferences states;
        private Catalog.Station station;
        private boolean wifi;

        public Transfer(@NonNull Context ctx, @NonNull WorkerParameters params) { super(ctx,params); }

        @NonNull @Override public Result doWork() {
            Context ctx = getApplicationContext();
            String sha = getInputData().getString("sha");
            token = getInputData().getString("token");
            states = prefs(ctx);
            wifi = getInputData().getBoolean("wifi",false);
            if (token == null || sha == null || !sha.matches("[a-f0-9]{64}")) return Result.failure();
            try {
                station = Catalog.find(ctx, getInputData().getString("station"));
                if (!sha.equals(station.sha)) {
                    setStatus(sha,"failed");
                    return Result.failure();
                }
            } catch (Exception e) {
                setStatus(sha,"failed");
                return Result.failure();
            }
            Object lock = new Object();
            Object writer = WRITERS.putIfAbsent(sha, lock);
            synchronized (writer == null ? lock : writer) {
                if (!current()) return Result.success();
                if (complete(ctx,station)) return Result.success();
                if (!connected(ctx,wifi)) {
                    setStatus(sha,"queued");
                    return Result.retry();
                }
                setStatus(sha,"downloading");
                try {
                    return download(ctx);
                } catch (Exception e) {
                    if (!current()) return Result.success();
                    if (getRunAttemptCount() < 4) {
                        setStatus(sha,"queued");
                        return Result.retry();
                    }
                    setStatus(sha,"failed");
                    return Result.failure();
                }
            }
        }

        private boolean current() { return !isStopped() && token.equals(states.getString(station.sha+".token","")); }

        private void setStatus(String sha, String status) {
            synchronized (STATE) {
                if (!isStopped() && token.equals(states.getString(sha+".token",""))) {
                    states.edit().putString(sha+".state",status).commit();
                }
            }
        }

        private Result download(Context ctx) throws Exception {
            File part = file(ctx,station,true);
            long offset = part.length();
            if (offset > station.bytes) throw new IOException("Invalid partial size");
            if (available(ctx) - RESERVE < station.bytes - offset) {
                setStatus(station.sha,"no-space");
                return Result.failure();
            }
            if (offset < station.bytes && !copy(ctx, part, offset)) {
                setStatus(station.sha,"queued");
                return Result.retry();
            }
            if (!current()) return Result.success();
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            try (FileInputStream input = new FileInputStream(part)) {
                byte[] buffer = new byte[131072];
                int length;
                while (current() && (length = input.read(buffer)) != -1) hash.update(buffer,0,length);
            }
            synchronized (STATE) {
                if (!current()) return Result.success();
                if (part.length() != station.bytes || !station.sha.equals(Catalog.hex(hash.digest()))) {
                    if (!part.delete()) throw new IOException("Cannot discard unverified recording");
                    setStatus(station.sha,"corrupt");
                    return Result.failure();
                }
                if (!part.renameTo(file(ctx,station,false))) throw new IOException("Cannot finalize recording");
                setStatus(station.sha,"downloaded");
            }
            return Result.success();
        }

        private boolean copy(Context ctx, File part, long offset) throws Exception {
            HttpURLConnection con = Catalog.connection(station.url);
            con.setRequestProperty("Range","bytes=" + offset + "-" + (station.bytes-1));
            try {
                int status = con.getResponseCode();
                String expected = "bytes " + offset + "-" + (station.bytes-1) + "/" + station.bytes;
                if (status == 200 && offset != 0) {
                    synchronized (STATE) {
                        if (current() && !part.delete()) throw new IOException("Cannot reset partial recording");
                    }
                    throw new IOException("Server ignored the resume range");
                }
                if (!(status == 206 && expected.equals(con.getHeaderField("Content-Range")) || status == 200 && offset == 0)) {
                    throw new IOException("Mismatched HTTP Range");
                }
                long deadline = SystemClock.elapsedRealtime() + 7 * 60_000;
                long checkNetwork = SystemClock.elapsedRealtime();
                try (InputStream in = con.getInputStream(); FileOutputStream out = new FileOutputStream(part, true)) {
                    byte[] bytes = new byte[131072];
                    while (current() && offset < station.bytes) {
                        long now = SystemClock.elapsedRealtime();
                        if (now >= deadline) break;
                        if (now - checkNetwork >= 1000) {
                            if (!connected(ctx,wifi)) break;
                            checkNetwork = now;
                        }
                        int n = in.read(bytes,0,(int)Math.min(bytes.length,station.bytes-offset));
                        if (n == -1) throw new IOException("Unexpected end of recording response");
                        if (!current()) break;
                        out.write(bytes,0,n);
                        offset += n;
                    }
                    out.getFD().sync();
                }
                return offset == station.bytes || !current();
            } finally {
                con.disconnect();
            }
        }
    }
}
