package app.vicefm.player;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.database.StandaloneDatabaseProvider;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import java.io.File;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import okhttp3.OkHttpClient;

@UnstableApi
public final class RadioService extends MediaSessionService {
    static volatile RadioService instance;
    static final long CACHE_LIMIT = 256L * 1024 * 1024;
    private MediaSession session;
    private DefaultMediaSourceFactory mediaSources;
    SimpleCache cache;
    private ExoPlayer player;
    private volatile SpectrumProcessor analyzer;
    private ExoPlayer candidate;
    private Catalog.Station selected, current, failed;
    private String error = "";
    private boolean meterEnabled;
    Runnable changed;
    boolean live = true;
    private final Map<String, long[]> clocks = new HashMap<>();

    @Override public void onCreate() {
        super.onCreate();
        cache = new SimpleCache(new File(getCacheDir(), "stream"), new LeastRecentlyUsedCacheEvictor(CACHE_LIMIT),
            new StandaloneDatabaseProvider(this));
        OkHttpClient http = new OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build();
        CacheDataSource.Factory source = new CacheDataSource.Factory().setCache(cache)
            .setUpstreamDataSourceFactory(new OkHttpDataSource.Factory(http)).setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);
        mediaSources = new DefaultMediaSourceFactory(source);
        analyzer = new SpectrumProcessor();
        player = newPlayer(analyzer, false);
        PendingIntent activity = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        session = new MediaSession.Builder(this, controls(player)).setSessionActivity(activity)
            .setCallback(new MediaSession.Callback() {
                @NonNull @Override public MediaSession.ConnectionResult onConnect(
                        @NonNull MediaSession session, @NonNull MediaSession.ControllerInfo controller) {
                    return new MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                        .setAvailablePlayerCommands(session.getPlayer().getAvailableCommands().buildUpon()
                            .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS).build()).build();
                }
            }).build();
        instance = this;
    }

    private ExoPlayer newPlayer(SpectrumProcessor spectrum, boolean local) {
        DefaultRenderersFactory renderers = new DefaultRenderersFactory(this) {
            @Override protected AudioSink buildAudioSink(Context context, boolean floatOutput, boolean playbackParams) {
                return new DefaultAudioSink.Builder(context)
                    .setAudioProcessors(new AudioProcessor[]{spectrum}).build();
            }
        };
        ExoPlayer created = new ExoPlayer.Builder(this, renderers)
            .setMediaSourceFactory(local ? new DefaultMediaSourceFactory(this) : mediaSources).build();
        created.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true);
        created.setHandleAudioBecomingNoisy(true);
        created.setRepeatMode(Player.REPEAT_MODE_ONE);
        return created;
    }

    private Player controls(ExoPlayer source) {
        return new ForwardingPlayer(source) {
            @Override public Commands getAvailableCommands() {
                return super.getAvailableCommands().buildUpon().add(COMMAND_SEEK_TO_NEXT)
                    .add(COMMAND_SEEK_TO_PREVIOUS).add(COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                    .add(COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM).build();
            }
            @Override public boolean isCommandAvailable(int command) { return getAvailableCommands().contains(command); }
            @Override public boolean hasNextMediaItem() { return current != null; }
            @Override public boolean hasPreviousMediaItem() { return current != null; }
            @Override public void seekToNext() { step(1); }
            @Override public void seekToPrevious() { step(-1); }
            @Override public void seekToNextMediaItem() { step(1); }
            @Override public void seekToPreviousMediaItem() { step(-1); }
            @Override public void pause() {
                cancelCandidate();
                source.pause();
                signal();
            }
            @Override public void stop() { stopListening(); }
        };
    }

    void signal() {
        if (changed != null) changed.run();
    }

    Catalog.Station selected() { return selected != null ? selected : current; }
    Catalog.Station current() { return current; }
    Catalog.Station failed() { return failed; }
    String error() { return error; }
    boolean ready() { return current != null && player.getPlaybackState() == Player.STATE_READY; }
    boolean playing() { return current != null && player.isPlaying(); }
    boolean listening() { return candidate != null || current != null && player.getPlayWhenReady(); }
    boolean buffering() { return candidate != null || current != null && player.getPlaybackState() == Player.STATE_BUFFERING; }
    long position() { return current == null ? 0 : player.getCurrentPosition(); }
    long duration() { return current == null ? 0 : current.duration; }

    void seek(String id, long milliseconds) {
        if (current != null && current.id.equals(id)) player.seekTo(clamp(milliseconds, current.duration));
    }

    float[] levels() { return analyzer.levels(); }
    void enableMeter(boolean enabled) {
        meterEnabled = enabled;
        analyzer.enabled = enabled;
    }

    private static long clamp(long value, long duration) { return Math.max(0,Math.min(duration-20,value)); }

    private void remember() {
        if (ready()) clocks.put(current.recording, new long[]{player.getCurrentPosition(), System.currentTimeMillis()});
    }

    private void cancelCandidate() {
        if (candidate != null) {
            ExoPlayer cancelled = candidate;
            candidate = null;
            cancelled.release();
        }
        selected = null;
    }

    void tune(Catalog.Station station, long milliseconds) {
        boolean local = Downloads.complete(this, station);
        cancelCandidate();
        error = "";
        failed = null;
        if (!local && !Downloads.connected(this, false)) {
            signal();
            throw new IllegalStateException("此频道的录音尚未下载，离线时无法收听");
        }
        long started = android.os.SystemClock.elapsedRealtime();
        selected = station;
        SpectrumProcessor pcm = new SpectrumProcessor();
        ExoPlayer next = newPlayer(pcm,local);
        candidate = next;
        Uri uri = local ? Uri.fromFile(Downloads.file(this, station, false)) : Uri.parse(station.url);
        MediaItem item = new MediaItem.Builder().setMediaId(station.id).setUri(uri).setMimeType(station.mime)
            .setMediaMetadata(new MediaMetadata.Builder().setTitle(station.name).setArtist("ViceFM").build()).build();
        next.addListener(new Player.Listener() {
            private boolean aligned;
            @Override public void onPlayerError(@NonNull PlaybackException failure) {
                if (next == candidate) failCandidate(station, "录音暂时无法播放");
                else if (next == player) {
                    error = "录音暂时无法播放";
                    failed = current;
                    signal();
                }
            }
            @Override public void onEvents(@NonNull Player source, @NonNull Player.Events events) {
                if (next == player) {
                    signal();
                    return;
                }
                if (next != candidate || next.getPlaybackState() != Player.STATE_READY) return;
                long measured = next.getDuration();
                if (measured == C.TIME_UNSET || !next.isCurrentMediaItemSeekable() ||
                    Math.abs(measured - station.duration) > Math.max(750, station.duration / 10000)) {
                    failCandidate(station,"无法验证录音时长或随机定位");
                    return;
                }
                if (!aligned && live) {
                    aligned = true;
                    long adjusted = (milliseconds + android.os.SystemClock.elapsedRealtime() - started) % station.duration;
                    if (Math.abs(adjusted - next.getCurrentPosition()) > 300) {
                        next.seekTo(clamp(adjusted,station.duration));
                        return;
                    }
                }
                activate(next, pcm, station);
            }
        });
        next.setMediaItem(item, clamp(milliseconds,station.duration));
        next.prepare();
        signal();
    }

    private void failCandidate(Catalog.Station station, String reason) {
        failed = station;
        error = reason;
        cancelCandidate();
        signal();
    }

    private void activate(ExoPlayer next, SpectrumProcessor pcm, Catalog.Station station) {
        // Stop the old output before the prepared station can acquire audio focus.
        remember();
        ExoPlayer previous = player;
        previous.pause();
        current = station;
        selected = null;
        candidate = null;
        analyzer.enabled = false;
        analyzer = pcm;
        pcm.enabled = meterEnabled;
        player = next;
        session.setPlayer(controls(next));
        previous.release();
        next.play();
        signal();
    }

    void stopListening() {
        remember();
        cancelCandidate();
        current = failed = null;
        error = "";
        player.stop();
        player.clearMediaItems();
        analyzer.enabled = false;
        signal();
    }

    private void step(int direction) {
        Catalog.Station from = selected();
        if (from == null) return;
        try {
            List<Catalog.Station> stations = Catalog.stations(this);
            int index = 0;
            while (index < stations.size() && !stations.get(index).id.equals(from.id)) index++;
            for (int offset = 1; offset < stations.size(); offset++) {
                int count = stations.size();
                Catalog.Station next = stations.get((index + direction * offset + count) % count);
                if (!Downloads.complete(this,next) && !Downloads.connected(this,false)) continue;
                long now = System.currentTimeMillis();
                long[] clock = clocks.get(next.recording);
                long point = clock == null ? (live ? now : 0) : clock[0] + (live ? now - clock[1] : 0);
                tune(next, point % next.duration);
                return;
            }
        } catch (Exception ignored) {
            // Keep the current radio if the catalog cannot supply another playable station.
        }
    }

    @Override public MediaSession onGetSession(@NonNull MediaSession.ControllerInfo controller) { return session; }

    @Override public void onDestroy() {
        instance = null;
        cancelCandidate();
        session.release();
        player.release();
        cache.release();
        super.onDestroy();
    }
}
