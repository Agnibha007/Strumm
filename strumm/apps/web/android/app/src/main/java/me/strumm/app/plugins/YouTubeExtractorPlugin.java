package me.strumm.app.plugins;

import android.content.Context;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.schabi.newpipe.extractor.NewPipe;
import org.schabi.newpipe.extractor.ServiceList;
import org.schabi.newpipe.extractor.StreamingService;
import org.schabi.newpipe.extractor.downloader.Downloader;
import org.schabi.newpipe.extractor.downloader.Request;
import org.schabi.newpipe.extractor.downloader.Response;
import org.schabi.newpipe.extractor.exceptions.ExtractionException;
import org.schabi.newpipe.extractor.linkhandler.LinkHandler;
import org.schabi.newpipe.extractor.linkhandler.LinkHandlerFactory;
import org.schabi.newpipe.extractor.localization.ContentCountry;
import org.schabi.newpipe.extractor.localization.Localization;
import org.schabi.newpipe.extractor.MetaInfo;
import org.schabi.newpipe.extractor.MediaFormat;
import org.schabi.newpipe.extractor.stream.AudioStream;
import org.schabi.newpipe.extractor.stream.Stream;
import org.schabi.newpipe.extractor.stream.StreamExtractor;
import org.schabi.newpipe.extractor.services.youtube.YoutubeService;

import java.io.IOException;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.Headers;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.RequestBody;
import okhttp3.ResponseBody;

/**
 * Capacitor plugin for on-device YouTube audio extraction using NewPipeExtractor.
 *
 * This plugin runs extraction on a background thread to avoid blocking the main thread.
 * It returns the best available audio-only stream URL for a given video ID.
 */
@CapacitorPlugin(name = "YouTubeExtractor")
public class YouTubeExtractorPlugin extends Plugin {

    private static final String TAG = "YouTubeExtractor";

    // Single-thread executor for extraction tasks (sequential to avoid rate limiting)
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    // Simple in-memory cache (could be persisted to disk if needed)
    private final java.util.Map<String, CacheEntry> cache = new java.util.concurrent.ConcurrentHashMap<>();
    private static final long CACHE_TTL_MS = 45 * 60 * 1000; // 45 minutes

    private boolean newPipeInitialized = false;
    private final OkHttpClient httpClient = new OkHttpClient();

    @Override
    protected void handleOnDestroy() {
        executor.shutdown();
        httpClient.dispatcher().executorService().shutdown();
        super.handleOnDestroy();
    }

    /**
     * Extract the best audio stream URL for a YouTube video ID.
     *
     * Input:
     *   - videoId (String): YouTube video ID (e.g., "dQw4w9WgXcQ")
     *
     * Output:
     *   - url (String): Direct audio stream URL
     *   - mimeType (String): MIME type of the stream
     *   - title (String): Video title
     *   - duration (Number): Duration in seconds
     *   - bitrate (Number): Audio bitrate in kbps
     */
    @PluginMethod
    public void extractAudio(PluginCall call) {
        String videoId = call.getString("videoId");

        if (videoId == null || videoId.trim().isEmpty()) {
            call.reject("videoId is required");
            return;
        }

        // Check cache first
        CacheEntry cached = cache.get(videoId);
        if (cached != null && !cached.isExpired()) {
            Log.d(TAG, "Cache hit for " + videoId);
            returnResult(call, cached);
            return;
        }

        // Run extraction on background thread
        executor.execute(() -> {
            try {
                ExtractionResult result = extractAudioUrl(videoId);
                if (result != null) {
                    // Cache the result
                    cache.put(videoId, new CacheEntry(result));
                    getActivity().runOnUiThread(() -> returnResult(call, result));
                } else {
                    getActivity().runOnUiThread(() -> call.reject("No audio stream found"));
                }
            } catch (Exception e) {
                Log.e(TAG, "Extraction failed for " + videoId, e);
                getActivity().runOnUiThread(() -> call.reject("Extraction failed: " + e.getMessage()));
            }
        });
    }

    /**
     * Clear the extraction cache.
     */
    @PluginMethod
    public void clearCache(PluginCall call) {
        cache.clear();
        call.resolve();
    }

    /**
     * Get cache status for debugging.
     */
    @PluginMethod
    public void getCacheStatus(PluginCall call) {
        JSObject result = new JSObject();
        result.put("size", cache.size());

        JSObject entries = new JSObject();
        for (String key : cache.keySet()) {
            CacheEntry entry = cache.get(key);
            JSObject entryObj = new JSObject();
            entryObj.put("videoId", key);
            entryObj.put("url", entry.result.url);
            entryObj.put("ageMs", System.currentTimeMillis() - entry.timestamp);
            entryObj.put("expired", entry.isExpired());
            entries.put(key, entryObj);
        }
        result.put("entries", entries);
        call.resolve(result);
    }

    private synchronized void ensureNewPipeInitialized() {
        if (!newPipeInitialized) {
            // Initialize NewPipe with OkHttpDownloader, default localization, and content country
            OkHttpDownloader downloader = new OkHttpDownloader(httpClient);
            
            // Use Localization.DEFAULT field directly
            Localization localization = Localization.DEFAULT;
            if (localization == null) {
                // Last resort: try fromLocale
                localization = Localization.fromLocale(Locale.getDefault());
            }
            if (localization == null) {
                throw new IllegalStateException("Could not initialize Localization");
            }
            
            ContentCountry country = new ContentCountry(Locale.getDefault().getCountry());
            NewPipe.init(downloader, localization, country);
            newPipeInitialized = true;
            Log.d(TAG, "NewPipe initialized");
        }
    }

    private ExtractionResult extractAudioUrl(String videoId) throws IOException, ExtractionException {
        Log.d(TAG, "Extracting audio for video: " + videoId);

        ensureNewPipeInitialized();

        // Get YouTube service from ServiceList
        YoutubeService service = ServiceList.YouTube;
        if (service == null) {
            Log.e(TAG, "Could not get YouTube service");
            return null;
        }

        // Create link handler for video URL
        String videoUrl = "https://www.youtube.com/watch?v=" + videoId;
        LinkHandlerFactory streamLHFactory = service.getStreamLHFactory();
        if (streamLHFactory == null) {
            Log.e(TAG, "Could not get stream link handler factory");
            return null;
        }

        LinkHandler linkHandler = streamLHFactory.fromUrl(videoUrl, videoId);
        if (linkHandler == null) {
            Log.e(TAG, "Could not create link handler for " + videoUrl);
            return null;
        }

        // Get stream extractor
        StreamExtractor streamExtractor = service.getStreamExtractor(linkHandler);
        if (streamExtractor == null) {
            Log.e(TAG, "Could not get stream extractor");
            return null;
        }

        // Fetch the stream info before accessing streams
        streamExtractor.fetchPage();

        // Extract audio streams
        List<AudioStream> audioStreams = streamExtractor.getAudioStreams();

        if (audioStreams == null || audioStreams.isEmpty()) {
            Log.w(TAG, "No audio streams found for " + videoId);
            return null;
        }

        // Find the best audio stream by bitrate
        AudioStream bestAudio = null;
        int bestBitrate = -1;

        for (AudioStream stream : audioStreams) {
            int bitrate = stream.getBitrate();
            if (bitrate > bestBitrate) {
                bestBitrate = bitrate;
                bestAudio = stream;
            }
        }

        if (bestAudio == null) {
            Log.w(TAG, "No suitable audio stream found for " + videoId);
            return null;
        }

        // Get video details for title/duration
        String title = "Unknown";
        long duration = 0;

        try {
            // Get metadata from stream extractor
            List<MetaInfo> metaInfos = streamExtractor.getMetaInfo();
            if (metaInfos != null && !metaInfos.isEmpty()) {
                MetaInfo meta = metaInfos.get(0);
                title = meta.getTitle();
            }
            // Get duration
            long length = streamExtractor.getLength();
            if (length > 0) {
                duration = length;
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not extract video info: " + e.getMessage());
        }

        // Get MIME type from stream format
        String mimeType = getMimeType(bestAudio);

        Log.d(TAG, "Selected stream: " + bestAudio.getUrl() + " (bitrate: " + bestBitrate + "kbps, format: " + bestAudio.getFormat() + ")");

        return new ExtractionResult(
            bestAudio.getUrl(),
            mimeType,
            title,
            duration,
            bestBitrate
        );
    }

    private String getMimeType(AudioStream stream) {
        if (stream.getFormat() != null) {
            MediaFormat format = stream.getFormat();
            String formatName = format.name().toLowerCase();
            switch (formatName) {
                case "m4a":
                case "mpeg_4":
                case "mp4":
                case "aac":
                    return "audio/mp4";
                case "webm":
                case "webma":
                    return "audio/webm";
                case "ogg":
                case "opus":
                case "webma_opus":
                    return "audio/ogg";
                case "flac":
                    return "audio/flac";
                case "mp3":
                    return "audio/mpeg";
                case "mp2":
                    return "audio/mpeg";
                case "wav":
                    return "audio/wav";
                case "aiff":
                case "aif":
                    return "audio/aiff";
                case "alac":
                    return "audio/alac";
            }
        }
        // Default fallback
        return "audio/mp4";
    }

    private void returnResult(PluginCall call, ExtractionResult result) {
        JSObject ret = new JSObject();
        ret.put("url", result.url);
        ret.put("mimeType", result.mimeType);
        ret.put("title", result.title);
        ret.put("duration", result.duration);
        ret.put("bitrate", result.bitrate);
        call.resolve(ret);
    }

    private void returnResult(PluginCall call, CacheEntry entry) {
        returnResult(call, entry.result);
    }

    private static class ExtractionResult {
        final String url;
        final String mimeType;
        final String title;
        final long duration;
        final int bitrate;

        ExtractionResult(String url, String mimeType, String title, long duration, int bitrate) {
            this.url = url;
            this.mimeType = mimeType;
            this.title = title;
            this.duration = duration;
            this.bitrate = bitrate;
        }
    }

    private static class CacheEntry {
        final ExtractionResult result;
        final long timestamp;

        CacheEntry(ExtractionResult result) {
            this.result = result;
            this.timestamp = System.currentTimeMillis();
        }

        boolean isExpired() {
            return System.currentTimeMillis() - timestamp > CACHE_TTL_MS;
        }
    }

    /**
     * OkHttp implementation of NewPipeExtractor's Downloader interface.
     * Only implements the abstract execute(Request) method; get/post/head are
     * default implementations that call execute().
     */
    private static class OkHttpDownloader extends Downloader {

        private final OkHttpClient client;

        OkHttpDownloader(OkHttpClient client) {
            this.client = client;
        }

        @Override
        public Response execute(Request request) throws IOException {
            String httpMethod = request.httpMethod();
            String url = request.url();
            Map<String, List<String>> headers = request.headers();
            byte[] data = request.dataToSend();
            Localization localization = request.localization();

            okhttp3.Request.Builder builder = new okhttp3.Request.Builder().url(url);
            if (headers != null) {
                // Convert Map<String, List<String>> to OkHttp Headers
                Headers.Builder headersBuilder = new Headers.Builder();
                for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                    for (String value : entry.getValue()) {
                        headersBuilder.add(entry.getKey(), value);
                    }
                }
                builder.headers(headersBuilder.build());
            }

            if (data != null && data.length > 0) {
                MediaType mediaType = MediaType.parse("application/json");
                RequestBody body = RequestBody.create(data, mediaType);
                builder.method(httpMethod, body);
            } else {
                builder.method(httpMethod, null);
            }

            okhttp3.Request okRequest = builder.build();

            try (okhttp3.Response response = client.newCall(okRequest).execute()) {
                ResponseBody body = response.body();
                byte[] content = body != null ? body.bytes() : new byte[0];
                String responseMessage = response.message();
                String latestUrl = response.request().url().toString();
                return new Response(response.code(), responseMessage, response.headers().toMultimap(), new String(content), latestUrl);
            }
        }
    }
}