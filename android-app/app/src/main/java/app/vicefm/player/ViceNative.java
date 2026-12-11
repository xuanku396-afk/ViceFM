package app.vicefm.player;

import android.content.ComponentName;
import android.os.Handler;
import android.os.Looper;

import androidx.media3.common.util.UnstableApi;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;

import java.io.File;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

@UnstableApi
@CapacitorPlugin(name = "ViceNative")
public final class ViceNative extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    private final Runnable stateListener = () -> notifyListeners("playback", status(RadioService.instance));
    private ListenableFuture<MediaController> controller;
    private volatile boolean destroyed;
    private final AtomicInteger sequence = new AtomicInteger();
    private boolean visible;
    private boolean meter;

    @Override public void load() {
        main.post(() -> {
            if (destroyed) return;
            SessionToken token = new SessionToken(getContext(), new ComponentName(getContext(), RadioService.class));
            controller = new MediaController.Builder(getContext(), token).buildAsync();
            controller.addListener(() -> {
                RadioService service = RadioService.instance;
                if (!destroyed && service != null) {
                    service.changed = stateListener;
                    service.enableMeter(visible && meter);
                    stateListener.run();
                }
            }, main::post);
        });
    }

    private interface Operation { void run(RadioService service) throws Exception; }
    private void playback(PluginCall call, Operation operation) {
        main.post(() -> {
            if (controller == null || destroyed) {
                call.reject("播放器尚未就绪");
                return;
            }
            controller.addListener(() -> {
                try {
                    controller.get();
                    RadioService service = RadioService.instance;
                    if (service == null) throw new IllegalStateException("播放器尚未就绪");
                    operation.run(service);
                } catch (Exception e) { call.reject(message(e)); }
            }, main::post);
        });
    }

    private static String message(Exception error) {
        return error.getMessage() == null ? "操作失败，请稍后重试" : error.getMessage();
    }

    private static JSObject status(RadioService service) {
        JSObject value = new JSObject();
        if (service == null) return value;
        if (service.selected() != null) value.put("selected", service.selected().id);
        if (service.current() != null) value.put("audible", service.current().id);
        if (service.failed() != null) value.put("failed", service.failed().id);
        value.put("ready", service.ready());
        value.put("playing", service.playing());
        value.put("intent", service.listening());
        value.put("time", service.position() / 1000.0);
        value.put("duration", service.duration() / 1000.0);
        value.put("error", service.error());
        value.put("buffering", service.buffering());
        return value;
    }

    @PluginMethod public void manifest(PluginCall call) {
        File dir = Catalog.activeFolder(getContext());
        JSObject value = new JSObject();
        if (dir != null) value.put("url", getBridge().getLocalUrl() + "/_capacitor_file_" +
            new File(dir,"manifest.json").getAbsolutePath());
        call.resolve(value);
    }

    @PluginMethod public void snapshot(PluginCall call) { playback(call, service -> call.resolve(status(service))); }

    @PluginMethod public void tune(PluginCall call) {
        int command = sequence.incrementAndGet();
        disk.execute(() -> {
            try {
                Catalog.Station station = Catalog.find(getContext(), call.getString("id"));
                Double time = call.getDouble("time",0.0);
                if (time.isNaN() || time.isInfinite()) throw new IllegalArgumentException("无效播放位置");
                playback(call, service -> {
                    if (command != sequence.get()) { call.resolve(status(service)); return; }
                    service.live = call.getBoolean("live",true);
                    service.tune(station, Math.round(time * 1000));
                    call.resolve(status(service));
                });
            } catch (Exception e) { call.reject(message(e)); }
        });
    }

    @PluginMethod public void seek(PluginCall call) {
        playback(call, service -> {
            Double time = call.getDouble("time",0.0);
            if (time.isNaN() || time.isInfinite()) throw new IllegalArgumentException("无效播放位置");
            service.seek(call.getString("id"), Math.round(time * 1000));
            call.resolve(status(service));
        });
    }

    @PluginMethod public void stop(PluginCall call) {
        sequence.incrementAndGet();
        playback(call, service -> {
            service.stopListening();
            call.resolve(new JSObject());
        });
    }

    @PluginMethod public void mode(PluginCall call) {
        playback(call, service -> {
            service.live = call.getBoolean("live",true);
            call.resolve();
        });
    }

    @PluginMethod public void spectrum(PluginCall call) {
        RadioService service = RadioService.instance;
        JSObject value = new JSObject();
        JSArray levels = new JSArray();
        if (service != null) for (float level : service.levels()) levels.put((Object) Double.valueOf(level));
        value.put("levels", levels);
        call.resolve(value);
    }

    @PluginMethod public void meter(PluginCall call) {
        main.post(() -> {
            meter = call.getBoolean("enabled",false);
            RadioService service = RadioService.instance;
            if (service != null) service.enableMeter(visible && meter);
            call.resolve();
        });
    }

    @PluginMethod public void resources(PluginCall call) {
        disk.execute(() -> {
            try {
                JSObject value = new JSObject();
                JSArray rows = new JSArray();
                for (Catalog.Station s : Catalog.stations(getContext())) {
                    JSObject row = new JSObject();
                    row.put("id",s.id);
                    row.put("name",s.name);
                    row.put("bytes",s.bytes);
                    row.put("received",Downloads.bytes(getContext(),s));
                    row.put("state",Downloads.state(getContext(),s));
                    rows.put(row);
                }
                value.put("stations",rows);
                value.put("downloaded",Downloads.usage(getContext(),".opus"));
                long temporary = Downloads.usage(getContext(),".part");
                RadioService service = RadioService.instance;
                if (service != null) temporary += service.cache.getCacheSpace();
                value.put("temporary",temporary);
                value.put("free",Downloads.available(getContext()));
                value.put("online",Downloads.connected(getContext(),false));
                value.put("wifi",Downloads.prefs(getContext()).getBoolean("wifi",false));
                call.resolve(value);
            } catch (Exception e) { call.reject(message(e)); }
        });
    }

    @PluginMethod public void downloads(PluginCall call) {
        disk.execute(() -> {
            try {
                String action = call.getString("action","");
                if (!action.matches("download|pause|cancel|delete|wifi")) throw new IllegalArgumentException("未知的下载操作");
                boolean wifi = call.getBoolean("wifi",Downloads.prefs(getContext()).getBoolean("wifi",false));
                List<Catalog.Station> rows = Catalog.stations(getContext());
                if (action.equals("wifi")) {
                    Downloads.prefs(getContext()).edit().putBoolean("wifi",wifi).commit();
                    for (Catalog.Station s : rows) {
                        String state = Downloads.state(getContext(),s);
                        if (state.equals("queued") || state.equals("downloading")) {
                            Downloads.stop(getContext(),s,"pause");
                            Downloads.enqueue(getContext(),s,wifi);
                        }
                    }
                } else {
                    JSArray ids = call.getArray("ids",new JSArray());
                    Map<String,Catalog.Station> selected = new LinkedHashMap<>();
                    for (Catalog.Station s : rows) for (int i=0;i<ids.length();i++) {
                        if (s.id.equals(ids.getString(i))) selected.put(s.id,s);
                    }
                    if (action.equals("download")) {
                        long required = 0;
                        for (Catalog.Station s : rows) {
                            String state = Downloads.state(getContext(),s);
                            if (selected.containsKey(s.id) || state.equals("queued") || state.equals("downloading"))
                                required += s.bytes - Downloads.bytes(getContext(),s);
                        }
                        if (Downloads.available(getContext()) - Downloads.RESERVE < required)
                            throw new IllegalStateException("剩余空间不足，无法下载所选录音");
                        for (Catalog.Station s : selected.values()) Downloads.enqueue(getContext(),s,wifi);
                    } else {
                        for (Catalog.Station s : selected.values()) Downloads.stop(getContext(),s,action);
                    }
                }
                call.resolve();
            } catch (Exception e) { call.reject(message(e)); }
        });
    }

    @PluginMethod public void updateCatalog(PluginCall call) {
        disk.execute(() -> {
            try {
                JSObject value = new JSObject();
                value.put("updated", CatalogUpdate.update(getContext()));
                call.resolve(value);
            } catch (Exception e) { call.reject(message(e)); }
        });
    }

    @Override protected void handleOnResume() {
        visible = true;
        if (RadioService.instance != null) RadioService.instance.enableMeter(meter);
    }

    @Override protected void handleOnPause() {
        visible = false;
        if (RadioService.instance != null) RadioService.instance.enableMeter(false);
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        RadioService service = RadioService.instance;
        if (service != null && service.changed == stateListener) {
            service.changed = null;
            service.enableMeter(false);
        }
        if (controller != null) MediaController.releaseFuture(controller);
        disk.shutdown();
    }
}
