package com.a4chand.jaanji;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * A4CHAND Jaan ji — thin WebView wrapper around the live panel website
 * (https://money-is-everything.up.railway.app). Login/API use the hosted
 * server; the bundled assets copy is only a fallback.
 *
 * Token bridging (critical for notifications): the panel web app stores
 * its login token in WebView localStorage under "a4s_token". The
 * background NotifyService cannot read WebView localStorage, so after
 * every page load this activity copies a non-empty token into
 * SharedPreferences (key "panel_token", see ApiClient). The web app can
 * also push the token proactively via the "A4PanelBridge" Javascript
 * interface (window.A4PanelBridge.setToken(token)). When the login page
 * loads with no token, the bridged token is cleared (logged out).
 */
public class MainActivity extends Activity {
    // Points at the live hosted backend on Railway (2026-11-27): the
    // WebView loads the live site, so login/API use the hosted server.
    private static final String BACKEND_URL = "https://money-is-everything.up.railway.app";
    /** Intent extra: URL the WebView should open (e.g. "/chat-v2/index.html" from a notification). */
    public static final String EXTRA_OPEN_URL = "openUrl";
    private static final int REQ_PERMISSIONS = 1001;
    private static final int REQ_FILE_CHOOSER = 1002;

    private WebView webView;
    // Splash overlay (1.17): branded loading screen until the first
    // page finishes, so launch is never a blank white screen.
    private View splashView;
    private boolean splashHidden;
    // Pending WebView permission request, held while Android runtime
    // permissions are asked (see onPermissionRequest below).
    private PermissionRequest pendingPermissionRequest;
    private ValueCallback<Uri[]> fileChooserCallback;
    private Uri cameraPhotoUri;
    // Pending download held while WRITE_EXTERNAL_STORAGE is asked on
    // Android 8/9 (API <= 28) — the in-app downloader writes to the
    // public Downloads folder itself there.
    private static final int REQ_DOWNLOAD_PERMISSION = 1003;
    private String pendingDownloadUrl;
    private String pendingDownloadDisposition;
    private String pendingDownloadMimeType;
    private String pendingDownloadSuggestedName;
    // Notification ids for completed downloads (tap opens the file).
    private static final AtomicInteger DOWNLOAD_NOTIF_ID = new AtomicInteger(10000);

    /** Lets the web app push its login token straight to native storage. */
    public class PanelBridge {
        @JavascriptInterface
        public void setToken(String token) {
            ApiClient.saveToken(MainActivity.this, token);
        }

        /** Lets the Chat V2 permission sheet open this app's system
         *  Settings page, so a user who tapped Block/Deny can Allow
         *  Camera / Microphone again. */
        @JavascriptInterface
        public void openAppSettings() {
            try {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception ignored) { }
        }

        /**
         * Lets the page open an external link through the Android app
         * chooser (see LINK_INTERCEPT_JS). JS-interface methods run on
         * a background thread, so the startActivity happens on the UI
         * thread. This is the ONLY way target="_blank" / window.open()
         * links are routed out — there is deliberately NO temp WebView
         * (see onCreateWindow below).
         */
        @JavascriptInterface
        public void openExternal(final String url) {
            if (url == null || url.isEmpty()) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    handleExternalLink(Uri.parse(url));
                }
            });
        }

        /**
         * VO-SECURE (2026-12-03): Chat V2 calls this when a view-once
         * page opens (true) and closes (false). FLAG_SECURE makes the
         * window's content invisible to screenshots and screen
         * recordings (black frames) and hides it from the Recents
         * thumbnail. It applies to the whole window, so it is only
         * ever set while the VO page is open and cleared the moment
         * it closes — the rest of the app stays fully normal.
         * JS-interface methods run on a background thread, so the
         * flag change happens on the UI thread.
         */
        @JavascriptInterface
        public void setSecure(final boolean secure) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (secure) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                }
            });
        }
    }

    /**
     * Blob-download bridge: the WebView fires DownloadListener with a
     * blob: URL for in-page generated files (e.g. Chat V2 media "Save"),
     * which no download manager can fetch. The page converts the blob to
     * base64 and hands it here; we write it to the public Downloads
     * folder so EVERY download in the app works the same way, no
     * exceptions.
     *
     * downloadUrl() is the deterministic path for the panel's own
     * <a download> buttons (Editors APK, Storage videos): the injected
     * LINK_INTERCEPT_JS catches those clicks in the page and calls this
     * directly, so the download does not depend on which WebView hook
     * (shouldOverrideUrlLoading vs DownloadListener) a given Android
     * version fires for a download-attribute link. The native hooks
     * stay as fallback for anything the page script misses.
     */
    public class DownloadBridge {
        @JavascriptInterface
        public void downloadUrl(final String url, final String suggestedName) {
            if (url == null || url.isEmpty()) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    downloadFileAuthenticated(url, "A4CHAND-Jaanji", null, null, suggestedName);
                }
            });
        }

        @JavascriptInterface
        public void saveBase64File(final String fileName, final String base64, final String mimeType) {
            // Empty payload means the in-page fetch failed — don't write
            // a 0-byte file and don't claim success.
            if (base64 == null || base64.isEmpty()) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Toast.makeText(MainActivity.this,
                                "Download fail ho gaya, dobara try karein.",
                                Toast.LENGTH_LONG).show();
                        notifyDownloadFailed(
                                (fileName == null || fileName.isEmpty()) ? "file" : fileName,
                                "Download fail ho gaya, dobara try karein.");
                    }
                });
                return;
            }
            // Blob downloads have no streamed progress — show the same
            // ongoing notification (indeterminate) so the user sees the
            // download in the shade, then a done/fail notification.
            final int progressId = DOWNLOAD_NOTIF_ID.incrementAndGet();
            final String progressName = (fileName == null || fileName.isEmpty())
                    ? "file" : fileName;
            postDownloadProgressIndeterminate(progressId, progressName);
            new Thread(new Runnable() {
                @Override
                public void run() {
                    final Uri saved = writeBase64ToDownloads(fileName, base64, mimeType);
                    final boolean done = saved != null;
                    final String name = fileName;
                    final String mime = mimeType;
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            cancelDownloadProgress(progressId);
                            Toast.makeText(MainActivity.this,
                                    done ? "Download ho gaya: " + name
                                            : "Download fail ho gaya, dobara try karein.",
                                    Toast.LENGTH_LONG).show();
                            if (done) notifyDownloadComplete(name, saved, mime);
                            else notifyDownloadFailed(name,
                                    "Download fail ho gaya, dobara try karein.");
                        }
                    });
                }
            }).start();
        }
    }

    /** Writes already-decoded bytes to Downloads; returns the saved Uri, or null on failure. */
    private Uri writeBase64ToDownloads(String fileName, String base64, String mimeType) {
        try {
            byte[] data = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            String name = (fileName == null || fileName.isEmpty())
                    ? "a4chand_" + System.currentTimeMillis() : fileName;
            String mime = (mimeType == null || mimeType.isEmpty())
                    ? "application/octet-stream" : mimeType;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
                cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = getContentResolver().insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri == null) return null;
                OutputStream os = getContentResolver().openOutputStream(uri);
                if (os == null) return null;
                os.write(data);
                os.close();
                return uri;
            } else {
                java.io.File dir = Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists()) dir.mkdirs();
                java.io.File file = uniqueDownloadFile(dir, name);
                java.io.FileOutputStream fos = new java.io.FileOutputStream(file);
                fos.write(data);
                fos.close();
                return Uri.fromFile(file);
            }
        } catch (Exception e) {
            return null;
        }
    }

    /** Same name free nahi hai to "name (1).ext", "name (2).ext" ... deta hai. */
    private static java.io.File uniqueDownloadFile(java.io.File dir, String name) {
        java.io.File file = new java.io.File(dir, name);
        if (!file.exists()) return file;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        int n = 1;
        while (file.exists()) {
            file = new java.io.File(dir, base + " (" + n + ")" + ext);
            n++;
        }
        return file;
    }

    /**
     * NOTIF-404 GUARD (2026-12-03, 1.14): purana Chat (V1) section panel
     * se remove ho chuka hai, is liye "/chat" ab SPA 404 dikhata hai.
     * 1.13 ne NAYI notifications ka URL theek kar diya tha, lekin shade
     * mein pehle se padi PURANI notifications apna purana "/chat"
     * PendingIntent lekar baithi rehti hain — nayi APK install karne ke
     * baad bhi un par tap karne se 404 aata hai. Is liye koi bhi "/chat"
     * URL (intent extra, deep link, ya in-page navigation) yahan
     * "/chat-v2/index.html" mein badal diya jata hai — 404 ab kisi bhi
     * raaste se nahi aa sakta. "/chat-v2..." ko haath nahi lagta.
     * Pure string logic hai, JVM test (RoutingTest) se cover hai.
     */
    static String normalizeOpenUrl(String url) {
        if (url == null || url.isEmpty()) return url;
        // Same-origin /chat path dhoondo: scheme+host ke baad ka hissa.
        int schemeEnd = url.indexOf("://");
        String afterHost = url;
        String prefix = "";
        if (schemeEnd >= 0) {
            int slash = url.indexOf('/', schemeEnd + 3);
            if (slash < 0) return url; // sirf host, koi path nahi
            prefix = url.substring(0, slash);
            afterHost = url.substring(slash);
        } else if (!url.startsWith("/")) {
            return url; // relative URL nahi, kuch aur hai
        }
        // Path nikaalo (query/fragment alag rakho, discard karte hain).
        int q = afterHost.indexOf('?');
        int h = afterHost.indexOf('#');
        int end = afterHost.length();
        if (q >= 0) end = Math.min(end, q);
        if (h >= 0) end = Math.min(end, h);
        String path = afterHost.substring(0, end);
        boolean isOldChat = "/chat".equals(path) || path.startsWith("/chat/");
        if (!isOldChat) return url;
        return prefix + "/chat-v2/index.html";
    }

    /**
     * STALE-NOTIFICATION PURGE (2026-12-03, 1.14): APK upgrade hote hi
     * shade mein padi purani notifications (jin ke PendingIntent abhi
     * bhi "/chat" kholte hain) ek dafa saaf kar di jati hain, taaki user
     * galti se bhi kisi mari hui notification par tap na kare. Sirf
     * version badalne par chalta hai — har launch par nahi, taaki is
     * version ki unread notifications barkarar rahen.
     */
    private void purgeStaleNotificationsOnUpgrade() {
        try {
            int current = getPackageManager()
                    .getPackageInfo(getPackageName(), 0).versionCode;
            android.content.SharedPreferences prefs =
                    getSharedPreferences(Config.PREFS, MODE_PRIVATE);
            int last = prefs.getInt("last_version_code", -1);
            if (last != -1 && last != current) {
                NotificationManager nm = (NotificationManager)
                        getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.cancelAll();
            }
            if (last != current) {
                prefs.edit().putInt("last_version_code", current).apply();
            }
        } catch (Exception ignored) { }
    }

    /**
     * SPLASH (1.17): simple branded loading screen — dark panel
     * background, green "A4CHAND" + "Jaan ji" + "Loading…". Built in
     * code (no layout XML) so the manual aapt2 build needs no extra
     * resources. Hidden on the first onPageFinished, or on a load
     * error (hideSplash), so it can never cover the panel or an
     * error page forever.
     */
    private View buildSplashView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor("#0B0F0E"));
        int pad = (int) TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 24, getResources().getDisplayMetrics());
        box.setPadding(pad, pad, pad, pad);
        TextView title = new TextView(this);
        title.setText("A4CHAND");
        title.setTextColor(Color.parseColor("#22C55E"));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 34);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        TextView sub = new TextView(this);
        sub.setText("Jaan ji");
        sub.setTextColor(Color.parseColor("#E5E7EB"));
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        sub.setGravity(Gravity.CENTER);
        TextView loading = new TextView(this);
        loading.setText("Loading…");
        loading.setTextColor(Color.parseColor("#9CA3AF"));
        loading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        loading.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = (int) TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 8, getResources().getDisplayMetrics());
        box.addView(title);
        box.addView(sub, lp);
        box.addView(loading, lp);
        return box;
    }

    private void hideSplash() {
        if (splashHidden) return;
        splashHidden = true;
        if (splashView != null) splashView.setVisibility(View.GONE);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        purgeStaleNotificationsOnUpgrade();
        webView = new WebView(this);
        FrameLayout root = new FrameLayout(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        splashView = buildSplashView();
        root.addView(splashView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportMultipleWindows(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        // MOBILE FIT (2026-12-05): WebView must honor the page's viewport
        // meta tag, otherwise it lays the panel out at a wide desktop
        // width (~980px) and shows it zoomed-in/cropped on a phone —
        // Editors (and every page) looks zoomed and never fits the
        // screen. setUseWideViewPort makes the meta tag apply;
        // setLoadWithOverviewMode zooms the page out to fit the width.
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        webView.addJavascriptInterface(new PanelBridge(), "A4PanelBridge");
        webView.addJavascriptInterface(new DownloadBridge(), "A4DownloadBridge");
        // ROOT CAUSE FIX (2026-11-29): this app previously had NO
        // WebChromeClient at all, so WebView never granted camera/mic to
        // the page — getUserMedia() was auto-denied even though the user
        // had ALLOWED Camera/Microphone in the phone's app permissions.
        // onPermissionRequest below forwards the phone-level grant into
        // the WebView; onShowFileChooser makes camera/gallery picks work.
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        String[] wanted = request.getResources();
                        java.util.ArrayList<String> granted = new java.util.ArrayList<>();
                        java.util.ArrayList<String> missing = new java.util.ArrayList<>();
                        for (String r : wanted) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) granted.add(r);
                                else missing.add(Manifest.permission.CAMERA);
                            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) granted.add(r);
                                else missing.add(Manifest.permission.RECORD_AUDIO);
                            }
                        }
                        if (missing.isEmpty()) {
                            request.grant(granted.toArray(new String[0]));
                        } else {
                            // Ask Android for the missing runtime permission(s)
                            // and hold this WebView request until the answer.
                            pendingPermissionRequest = request;
                            requestPermissions(missing.toArray(new String[0]), REQ_PERMISSIONS);
                        }
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingPermissionRequest == request) pendingPermissionRequest = null;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
                fileChooserCallback = callback;
                cameraPhotoUri = null;
                try {
                    Intent content = new Intent(Intent.ACTION_GET_CONTENT);
                    content.addCategory(Intent.CATEGORY_OPENABLE);
                    String accept = (params.getAcceptTypes() != null && params.getAcceptTypes().length > 0)
                            ? params.getAcceptTypes()[0] : "*/*";
                    content.setType(accept == null || accept.isEmpty() ? "*/*" : accept);
                    Intent chooser;
                    if (params.isCaptureEnabled() && accept != null && accept.contains("video")) {
                        // Video capture: MediaStore output Uri (no FileProvider needed).
                        android.content.ContentValues cv = new android.content.ContentValues();
                        cv.put(MediaStore.Video.Media.DISPLAY_NAME, "a4chand_" + System.currentTimeMillis() + ".mp4");
                        cv.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                        cameraPhotoUri = getContentResolver().insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, cv);
                        Intent cam = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
                        if (cameraPhotoUri != null) cam.putExtra(MediaStore.EXTRA_OUTPUT, cameraPhotoUri);
                        chooser = Intent.createChooser(content, "Choose or record a video");
                        chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new android.os.Parcelable[]{cam});
                    } else if (params.isCaptureEnabled() && accept != null && accept.startsWith("image/")) {
                        // Camera capture: MediaStore output Uri (no FileProvider needed).
                        android.content.ContentValues cv = new android.content.ContentValues();
                        cv.put(MediaStore.Images.Media.DISPLAY_NAME, "a4chand_" + System.currentTimeMillis() + ".jpg");
                        cv.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                        cameraPhotoUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                        Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                        if (cameraPhotoUri != null) cam.putExtra(MediaStore.EXTRA_OUTPUT, cameraPhotoUri);
                        chooser = Intent.createChooser(content, "Choose or take a photo");
                        chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new android.os.Parcelable[]{cam});
                    } else {
                        chooser = Intent.createChooser(content, "Choose a file");
                    }
                    startActivityForResult(chooser, REQ_FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException e) {
                    fileChooserCallback = null;
                    return false;
                }
            }

            /**
             * NEW-WINDOW FIX (2026-12-03, replaces the 1.10 attempt):
             * 1.10 created a temp WebView here and destroyed it right
             * after the transport handshake (cleanupNewWindow). That
             * destroy races Chromium's async popup setup — the native
             * WebContents still references the WebView — and the process
             * dies (native crash). Android then restarts MainActivity,
             * so tapping OPEN WEBSITE looked like "app restart ho jati
             * hai". There is deliberately NO temp WebView anymore:
             * target="_blank" / window.open() links are intercepted in
             * the page itself (LINK_INTERCEPT_JS, injected on every
             * page load) and routed straight to the app chooser via
             * PanelBridge.openExternal, with the main WebViewClient's
             * shouldOverrideUrlLoading as the second layer. Returning
             * false here only swallows anything exotic that still slips
             * through — it can never crash or restart the app.
             */
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog,
                    boolean isUserGesture, Message resultMsg) {
                return false;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                // NOTIF-404 GUARD: purana /chat kahin se bhi aaye (stale
                // intent, deep link, in-page link) -> Chat V2 kholo.
                String fixed = normalizeOpenUrl(uri.toString());
                if (!fixed.equals(uri.toString())) {
                    view.loadUrl(fixed);
                    return true;
                }
                // Upload downloads (e.g. Editors "Download APK") are
                // intercepted here — see isDownloadableFile().
                if (isDownloadableFile(uri)) {
                    downloadFileAuthenticated(uri.toString(), "A4CHAND-Jaanji", null, null, null);
                    return true;
                }
                return handleExternalLink(uri);
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                String fixed = normalizeOpenUrl(url);
                if (!fixed.equals(url)) {
                    view.loadUrl(fixed);
                    return true;
                }
                Uri uri = Uri.parse(url);
                if (isDownloadableFile(uri)) {
                    downloadFileAuthenticated(url, "A4CHAND-Jaanji", null, null, null);
                    return true;
                }
                return handleExternalLink(uri);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                hideSplash();
                bridgeTokenFromLocalStorage(url);
                injectLinkInterceptor();
                syncSecureFlag();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                    WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    hideSplash();
                    Toast.makeText(MainActivity.this,
                            "Internet nahi hai ya server nahi khul raha — dobara try karein.",
                            Toast.LENGTH_LONG).show();
                }
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int errorCode,
                    String description, String failingUrl) {
                hideSplash();
                Toast.makeText(MainActivity.this,
                        "Internet nahi hai ya server nahi khul raha — dobara try karein.",
                        Toast.LENGTH_LONG).show();
            }
        });
        // DOWNLOAD (2026-12-04, 1.16): har download in-app fetch se
        // hota hai (dekho downloadFileAuthenticated) — DownloadManager
        // ko URL dena band kar diya, kyunke wahi root cause tha: us ka
        // apna alag process hota hai, Bearer token nahi bhejta, aur
        // kuch phones (Infinix/XOS waghera) par us ki queue khamoshi
        // se atak jati hai — toast "shuru ho gaya" dikha kar file kabhi
        // Downloads mein nahi aati. Blob: downloads pehle ki tarah
        // A4DownloadBridge se likhe jate hain.
        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent,
                    String contentDisposition, String mimetype, long contentLength) {
                if (url != null && url.startsWith("blob:")) {
                    downloadBlob(url, contentDisposition, mimetype);
                } else {
                    downloadFileAuthenticated(url, userAgent, contentDisposition, mimetype, null);
                }
            }
        });
        requestNeededPermissions();
        startNotifyService();
        String openUrl = getIntent() != null
                ? getIntent().getStringExtra(EXTRA_OPEN_URL) : null;
        if (openUrl != null && !openUrl.isEmpty()) {
            webView.loadUrl(normalizeOpenUrl(openUrl));
        } else if (BACKEND_URL != null && !BACKEND_URL.isEmpty()) {
            webView.loadUrl(BACKEND_URL);
        } else {
            webView.loadUrl("file:///android_asset/www/index.html");
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && webView != null) {
            String openUrl = intent.getStringExtra(EXTRA_OPEN_URL);
            if (openUrl != null && !openUrl.isEmpty()) {
                webView.loadUrl(normalizeOpenUrl(openUrl));
            }
        }
    }

    /**
     * VO-SECURE safety net: after every full page load, re-sync
     * FLAG_SECURE with whether the view-once page is actually open.
     * This guarantees the flag can never get stuck ON (e.g. the page
     * reloaded while a VO page was open) or stuck OFF.
     */
    private void syncSecureFlag() {
        if (webView == null) return;
        webView.evaluateJavascript(
                "(function(){try{if(window.A4PanelBridge){var p=document.getElementById('vo-page');"
                + "window.A4PanelBridge.setSecure(!!p && !p.classList.contains('hidden'));}}catch(e){}})();",
                null);
    }

    /**
     * Copy the panel login token out of WebView localStorage into
     * SharedPreferences for NotifyService. Tries "a4s_token" first, then
     * the generic "token" key. On the login page with no token, clear the
     * bridged token so a logged-out user gets no notifications.
     */
    private void bridgeTokenFromLocalStorage(final String url) {
        if (webView == null) return;
        webView.evaluateJavascript(
                "(function(){try{return localStorage.getItem('a4s_token')"
                        + "||localStorage.getItem('token')||'';}catch(e){return '';}})();",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (value == null) return;
                        String tok = value.trim();
                        if (tok.startsWith("\"") && tok.endsWith("\"") && tok.length() >= 2) {
                            tok = tok.substring(1, tok.length() - 1);
                        }
                        if (!tok.isEmpty() && !"null".equals(tok)) {
                            ApiClient.saveToken(MainActivity.this, tok);
                        } else if (url != null && url.contains("/login")) {
                            ApiClient.clearToken(MainActivity.this);
                        }
                    }
                });
    }

    /**
     * EXTERNAL LINKS (2026-12-02, chooser 2026-12-04): ANY http(s) link
     * that is not the panel's own domain shows a 3-option chooser:
     * "Open in Chrome" / "Open in app browser" (WebView mein hi khule)
     * / "Copy link". The panel's own pages stay inside the WebView
     * (no chooser). tel:/mailto:/geo:/intent: links still go out
     * through the system app chooser — WebView un ko khol nahi sakta.
     * Returns true when the URL was handled here (WebView must not
     * load it).
     */
    private boolean handleExternalLink(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null) return false;
        String host = uri.getHost();
        // Panel's own pages (and local files) stay in the WebView.
        if (("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                && ("money-is-everything.up.railway.app".equalsIgnoreCase(host)
                        || host == null || host.isEmpty())) {
            return false;
        }
        // Web links -> 3-option chooser (Chrome / in-app / copy).
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            showLinkChooser(uri);
            return true;
        }
        // Everything else (tel:, mailto:, geo:, intent:...) goes out
        // through the system app chooser.
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(intent, "Kis app mein kholna hai?");
            startActivity(chooser);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Is link ko kholne wali koi app nahi mili.",
                    Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "Link nahi khul saka.", Toast.LENGTH_LONG).show();
        }
        return true;
    }

    /** Known browser packages — excluded when looking for an "Open in
     *  app" handler, so the extra chooser option is a real app
     *  (Instagram, TikTok, YouTube, ...) and never just another
     *  browser. */
    private static final java.util.Set<String> BROWSER_PACKAGES =
            new java.util.HashSet<>(java.util.Arrays.asList(
                    "com.android.chrome", "com.chrome.beta", "com.chrome.dev",
                    "com.chrome.canary", "com.android.browser",
                    "org.mozilla.firefox", "org.mozilla.firefox_beta",
                    "org.mozilla.fenix", "com.microsoft.emmx",
                    "com.opera.browser", "com.opera.mini.native",
                    "com.brave.browser", "com.samsung.android.samsunginternet",
                    "com.duckduckgo.mobile.android", "com.vivaldi.browser",
                    "com.yandex.browser", "com.tencent.mtt",
                    "com.UCMobile.intl", "com.kiwibrowser.browser"));

    /** One candidate app that can open a link (pure data — JVM-tested). */
    static class AppCandidate {
        final String pkg;
        final String label;
        AppCandidate(String pkg, String label) { this.pkg = pkg; this.label = label; }
    }

    /**
     * OPEN-IN-APP (2026-12-05): pick the first non-browser app that can
     * open this link (Instagram for an instagram.com link, TikTok,
     * YouTube, ...). Returns null when no installed non-browser app
     * handles it — then the chooser keeps its 3 options. Pure logic so
     * the JVM test can cover it: candidates are (package, label) pairs
     * in PackageManager order; our own package and known browsers are
     * skipped. A candidate with an empty label falls back to its
     * package name.
     */
    static AppCandidate pickOpenInApp(List<AppCandidate> candidates,
            String ownPackage) {
        if (candidates == null) return null;
        for (AppCandidate c : candidates) {
            if (c == null || c.pkg == null || c.pkg.isEmpty()) continue;
            if (c.pkg.equals(ownPackage)) continue;
            if (BROWSER_PACKAGES.contains(c.pkg)) continue;
            String label = (c.label == null || c.label.isEmpty()) ? c.pkg : c.label;
            return new AppCandidate(c.pkg, label);
        }
        return null;
    }

    /** Resolve the "Open in app" target for a link, or null. Needs the
     *  <queries> block in AndroidManifest.xml (Android 11+ package
     *  visibility), otherwise queryIntentActivities sees nothing. */
    private AppCandidate resolveOpenInApp(Uri uri) {
        try {
            Intent probe = new Intent(Intent.ACTION_VIEW, uri);
            List<ResolveInfo> infos = getPackageManager()
                    .queryIntentActivities(probe, PackageManager.MATCH_DEFAULT_ONLY);
            List<AppCandidate> cands = new ArrayList<>();
            for (ResolveInfo ri : infos) {
                if (ri == null || ri.activityInfo == null) continue;
                String pkg = ri.activityInfo.packageName;
                CharSequence label = null;
                try { label = ri.loadLabel(getPackageManager()); } catch (Exception ignored) { }
                cands.add(new AppCandidate(pkg, label == null ? "" : label.toString()));
            }
            return pickOpenInApp(cands, getPackageName());
        } catch (Exception e) {
            return null;
        }
    }

    /** Open the link directly in the resolved app. */
    private void openInApp(Uri uri, String pkg) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.setPackage(pkg);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Ye app is link ko nahi khol saki.",
                    Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "Link nahi khul saka.", Toast.LENGTH_LONG).show();
        }
    }

    /** "Open in Chrome" / "Open in app browser" / "Copy link" chooser —
     *  plus "Open in <App>" first when an installed non-browser app can
     *  handle the link (e.g. Instagram for an instagram.com link). */
    private void showLinkChooser(final Uri uri) {
        try {
            final String url = uri.toString();
            final AppCandidate app = resolveOpenInApp(uri);
            final List<String> opts = new ArrayList<>();
            if (app != null) opts.add("Open in " + app.label);
            opts.add("Open in Chrome");
            opts.add("Open in app browser");
            opts.add("Copy link");
            final String[] options = opts.toArray(new String[0]);
            final int appIndex = app != null ? 0 : -1;
            new AlertDialog.Builder(this)
                    .setTitle("Link kaise kholna hai?")
                    .setItems(options, new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            if (appIndex >= 0 && which == appIndex) {
                                openInApp(uri, app.pkg);
                                return;
                            }
                            int base = appIndex >= 0 ? 1 : 0;
                            if (which == base) {
                                openInChrome(uri);
                            } else if (which == base + 1) {
                                if (webView != null) webView.loadUrl(url);
                            } else {
                                ClipboardManager cm = (ClipboardManager)
                                        getSystemService(Context.CLIPBOARD_SERVICE);
                                if (cm != null) {
                                    cm.setPrimaryClip(ClipData.newPlainText("link", url));
                                    Toast.makeText(MainActivity.this,
                                            "Link copy ho gaya.", Toast.LENGTH_SHORT).show();
                                }
                            }
                        }
                    })
                    .setNegativeButton("Cancel", null)
                    .show();
        } catch (Exception e) {
            // Dialog na khul sake to purana system chooser fallback.
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(Intent.createChooser(intent, "Kis app mein kholna hai?"));
            } catch (Exception ignored) { }
        }
    }

    /** Chrome mein kholo; Chrome na ho to kisi bhi browser ka chooser. */
    private void openInChrome(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.setPackage("com.android.chrome");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(Intent.createChooser(intent, "Kis app mein kholna hai?"));
            } catch (Exception ignored) {
                Toast.makeText(this, "Browser nahi mila.", Toast.LENGTH_LONG).show();
            }
        } catch (Exception e) {
            Toast.makeText(this, "Link nahi khul saka.", Toast.LENGTH_LONG).show();
        }
    }

    /**
     * LINK INTERCEPTION (2026-12-03): WebView NEVER calls
     * shouldOverrideUrlLoading for target="_blank" links or
     * window.open() — it asks for a new window instead. Creating that
     * window (1.10) crashed the app on destroy, so links are now
     * intercepted inside the page itself, before any new window is
     * requested:
     *  - a capture-phase click listener catches _blank anchors and
     *    routes them (external -> chooser via openExternal, internal
     *    -> same-tab navigation);
     *  - the same listener catches the panel's own <a download>
     *    buttons (Editors APK, Storage videos) FIRST and hands them
     *    straight to A4DownloadBridge.downloadUrl — this is the
     *    deterministic download path (1.16): it does not depend on
     *    which WebView hook a given Android version fires for a
     *    download-attribute link, and preventDefault stops the
     *    navigation so the native hooks cannot double-download;
     *  - (1.17) the same listener also catches PLAIN same-origin
     *    download links with no download attribute — Storage's
     *    "Download Video" button is a bare <a href> to
     *    /auto-editor-app/outputs/*.mp4, so it used to depend on
     *    shouldOverrideUrlLoading/DownloadListener firing for a
     *    video URL. isDl() mirrors the native isDownloadableFile
     *    rule, so those taps now go straight to the authenticated
     *    downloader too;
     *  - window.open is overridden the same way (Chat V2's "Open in
     *    Chrome" uses it; its return value is unused there, so null
     *    is safe);
     *  - a MutationObserver strips target="_blank" from anchors as
     *    they appear, so even a missed click becomes a normal
     *    navigation handled by the main shouldOverrideUrlLoading.
     * Listeners are delegated + observed, so they survive the panel
     * SPA's client-side route changes; injection runs on every full
     * page load (onPageFinished).
     */
    private static final String LINK_INTERCEPT_JS =
            "(function(){"
            + "if(window.__a4LinkFix)return;window.__a4LinkFix=true;"
            + "function isExt(u){try{var a=document.createElement('a');a.href=u;"
            + "return (a.protocol==='http:'||a.protocol==='https:')&&a.hostname"
            + "&&a.hostname!=='money-is-everything.up.railway.app';}catch(e){return false;}}"
            + "function isSpecial(u){return u.indexOf('tel:')===0||u.indexOf('mailto:')===0"
            + "||u.indexOf('intent:')===0||u.indexOf('geo:')===0;}"
            + "function isDl(u){try{var a=document.createElement('a');a.href=u;"
            + "if(a.hostname!=='money-is-everything.up.railway.app')return false;"
            + "var p=(a.pathname||'').toLowerCase();"
            + "if(p.indexOf('/uploads/')===0){var s=p.split('/').pop();var d=s.lastIndexOf('.');"
            + "if(d<=0||d===s.length-1)return false;var x=s.slice(d+1);"
            + "return x!=='html'&&x!=='htm';}"
            + "if(p.indexOf('/auto-editor-app/outputs/')===0){"
            + "return /\\.(mp4|webm|mov|mkv|avi|m4v)$/.test(p);}return false;}catch(e){return false;}}"
            + "function route(u){if(!u||typeof u!=='string')return;"
            + "if(isExt(u)||isSpecial(u)){try{window.A4PanelBridge.openExternal(u);}catch(e){}}"
            + "else{window.location.href=u;}}"
            + "document.addEventListener('click',function(e){"
            + "var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;"
            + "if(!a)return;var t=a.getAttribute('target');"
            + "if(a.hasAttribute('download')&&!isExt(a.href)&&!isSpecial(a.href)){"
            + "e.preventDefault();e.stopPropagation();"
            + "try{window.A4DownloadBridge.downloadUrl(a.href,a.getAttribute('download')||'');}"
            + "catch(e2){window.location.href=a.href;}return;}"
            + "if(!isExt(a.href)&&!isSpecial(a.href)&&isDl(a.href)){"
            + "e.preventDefault();e.stopPropagation();"
            + "try{window.A4DownloadBridge.downloadUrl(a.href,a.getAttribute('download')||'');}"
            + "catch(e2){window.location.href=a.href;}return;}"
            + "if(t&&t.toLowerCase()==='_blank'){e.preventDefault();e.stopPropagation();route(a.href);}"
            + "},true);"
            + "var _open=window.open;"
            + "window.open=function(url){if(!url||typeof url!=='string')return null;"
            + "if(isExt(url)||isSpecial(url)){try{window.A4PanelBridge.openExternal(url);}catch(e){}return null;}"
            + "window.location.href=url;return window;};"
            + "function strip(){var l=document.querySelectorAll('a[target=\"_blank\"]');"
            + "for(var i=0;i<l.length;i++){l[i].removeAttribute('target');}}"
            + "strip();"
            + "try{var mo=new MutationObserver(function(){strip();});"
            + "mo.observe(document.documentElement,{subtree:true,childList:true,"
            + "attributes:true,attributeFilter:['target']});}catch(e){}"
            + "})();";

    private void injectLinkInterceptor() {
        if (webView == null) return;
        webView.evaluateJavascript(LINK_INTERCEPT_JS, null);
    }

    /**
     * Is this navigation a download of a panel file? Same-origin only.
     *  - /uploads/* (Editors & Updates APKs, slot files, images, docs,
     *    videos, audio — any uploaded file with an extension). /uploads/
     *    never serves a page, and a missing file is caught by the
     *    text/html SPA-fallback check in the downloader, so any
     *    extension except a page (.html/.htm) is a download.
     *  - /auto-editor-app/outputs/* (Storage videos) with a video
     *    extension.
     * Videos are included on purpose: a <video> element's own playback
     * never reaches shouldOverrideUrlLoading (subresource), so a
     * main-frame navigation to a video URL is always a user tap on a
     * download/play link — and a tap on the panel's Download button
     * must download, not just play inline. Pure (host, path) logic so
     * the JVM test can cover it without an Android runtime.
     */
    static boolean isDownloadableFile(String host, String path) {
        if (host == null || path == null) return false;
        if (!"money-is-everything.up.railway.app".equalsIgnoreCase(host)) return false;
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.startsWith("/uploads/")) {
            String last = lower.substring("/uploads/".length());
            int slash = last.lastIndexOf('/');
            String name = slash >= 0 ? last.substring(slash + 1) : last;
            int dot = name.lastIndexOf('.');
            if (dot <= 0 || dot == name.length() - 1) return false;
            String ext = name.substring(dot + 1);
            return !"html".equals(ext) && !"htm".equals(ext);
        }
        if (lower.startsWith("/auto-editor-app/outputs/")) {
            return lower.endsWith(".mp4") || lower.endsWith(".webm")
                    || lower.endsWith(".mov") || lower.endsWith(".mkv")
                    || lower.endsWith(".avi") || lower.endsWith(".m4v");
        }
        return false;
    }

    private boolean isDownloadableFile(Uri uri) {
        if (uri == null) return false;
        return isDownloadableFile(uri.getHost(), uri.getPath());
    }

    /** Same-origin panel download path? (Used for the SPA-fallback check.) */
    private static boolean isPanelDownloadPath(String url) {
        try {
            Uri uri = Uri.parse(url);
            String host = uri.getHost();
            String path = uri.getPath();
            if (host == null || path == null) return false;
            if (!"money-is-everything.up.railway.app".equalsIgnoreCase(host)) return false;
            return path.startsWith("/uploads/") || path.startsWith("/auto-editor-app/outputs/");
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * File name from a Content-Disposition header ("attachment;
     * filename=\"x.mp4\"" or filename=x.mp4, incl. RFC 5987
     * filename*=UTF-8''...). Returns null when there is none, so the
     * caller falls back to the suggested name / URL guessing. Pure
     * string logic — covered by the JVM test.
     */
    static String fileNameFromDisposition(String disposition, String fallback) {
        if (disposition != null) {
            String lower = disposition.toLowerCase(Locale.ROOT);
            int star = lower.indexOf("filename*=");
            if (star >= 0) {
                String v = disposition.substring(star + "filename*=".length()).trim();
                int pct = v.indexOf("''");
                if (pct >= 0) v = v.substring(pct + 2);
                v = stripDispositionQuotes(v);
                if (!v.isEmpty()) return decodePercent(v);
            }
            int i = lower.indexOf("filename=");
            if (i >= 0) {
                String v = stripDispositionQuotes(
                        disposition.substring(i + "filename=".length()).trim());
                // Cut off at the next parameter ("; ...").
                int semi = v.indexOf(';');
                if (semi >= 0) v = v.substring(0, semi).trim();
                if (!v.isEmpty()) return v;
            }
        }
        return fallback;
    }

    private static String stripDispositionQuotes(String v) {
        v = v.trim();
        if (v.length() >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
            v = v.substring(1, v.length() - 1);
        }
        return v;
    }

    private static String decodePercent(String v) {
        try {
            return java.net.URLDecoder.decode(v, "UTF-8");
        } catch (Exception e) {
            return v;
        }
    }

    /**
     * UNIVERSAL DOWNLOAD (2026-12-04, 1.16 — replaces the 2026-12-02
     * DownloadManager path).
     *
     * ROOT CAUSES (user report: "NOTHING downloads" — Editors APKs and
     * Storage videos):
     *  1. Every download used to be handed to Android's DownloadManager
     *     (enqueueDownload). DownloadManager runs as a separate system
     *     process with its own network stack: it got the URL + cookies
     *     only — never the panel's Bearer token — and the app had zero
     *     visibility into the result. On several OEM ROMs (Infinix/XOS
     *     included) its queue silently stalls when its background work
     *     is restricted: the app already toasted "Download shuru ho
     *     gaya", but no file ever lands in Downloads and no system
     *     notification appears. That is exactly the reported symptom.
     *  2. Storage videos never reached any download code at all:
     *     isDownloadableUpload only matched /uploads/, so a tap on
     *     /auto-editor-app/outputs/*.mp4 fell through to plain WebView
     *     navigation, relying on the editor's Content-Disposition:
     *     attachment header surviving the proxy AND on WebView firing
     *     DownloadListener instead of playing the video inline.
     *  3. A download-attribute (<a download>) tap does not reliably
     *     reach shouldOverrideUrlLoading on every Android version, so
     *     the native hooks alone were never a complete net.
     *
     * The fix: the app now fetches the file ITSELF on a background
     * thread (HttpURLConnection, streaming 8 KB at a time — no base64,
     * no whole-file-in-memory, so 10–50 MB videos are fine) and writes
     * it straight into the public Downloads folder via MediaStore
     * (Android 10+) or the public dir (older). The request carries the
     * WebView cookies AND the panel Bearer token from ApiClient (the
     * token bridged from localStorage), so authenticated files work
     * too. The app knows the real outcome: success -> "Download ho
     * gaya" toast + a system notification (tap opens the file); the
     * SPA fallback (missing file -> server answers index.html 200
     * text/html) and 404/401/network failures each get their own
     * clear toast instead of silent nothing. Three entry points feed
     * this one method so no tap can slip through: the injected page
     * script (A4DownloadBridge.downloadUrl, deterministic), the
     * shouldOverrideUrlLoading intercept, and DownloadListener.
     */
    private void downloadFileAuthenticated(final String url, final String userAgent,
            final String contentDisposition, final String mimetype,
            final String suggestedName) {
        if (url == null || url.isEmpty()) {
            Toast.makeText(this, "Download link khaali hai.", Toast.LENGTH_LONG).show();
            return;
        }
        // Android 8/9 need WRITE_EXTERNAL_STORAGE to write the public
        // Downloads folder directly.
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
            pendingDownloadUrl = url;
            pendingDownloadDisposition = contentDisposition;
            pendingDownloadMimeType = mimetype;
            pendingDownloadSuggestedName = suggestedName;
            requestPermissions(
                    new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                    REQ_DOWNLOAD_PERMISSION);
            return;
        }
        runAuthenticatedDownload(url, userAgent, contentDisposition, mimetype, suggestedName);
    }

    private void runAuthenticatedDownload(final String url, final String userAgent,
            final String contentDisposition, final String mimetype,
            final String suggestedName) {
        final String startName = (suggestedName != null && !suggestedName.isEmpty())
                ? suggestedName : URLUtil.guessFileName(url, contentDisposition, mimetype);
        Toast.makeText(this, "Download shuru ho gaya: " + startName,
                Toast.LENGTH_LONG).show();
        new Thread(new Runnable() {
            @Override
            public void run() {
                String problem = null; // "missing" | "denied" | "network" | "write" | "server:NNN"
                String mime = mimetype;
                String fileName = startName;
                Uri savedUri = null;
                HttpURLConnection conn = null;
                // Ongoing progress notification (1.17): the user sees MB
                // downloaded / total while the file streams in.
                final int progressId = DOWNLOAD_NOTIF_ID.incrementAndGet();
                try {
                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setRequestMethod("GET");
                    conn.setInstanceFollowRedirects(true);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(60000);
                    conn.setRequestProperty("User-Agent",
                            userAgent != null ? userAgent : "A4CHAND-Jaanji");
                    String cookie = CookieManager.getInstance().getCookie(url);
                    if (cookie != null && !cookie.isEmpty()) {
                        conn.setRequestProperty("Cookie", cookie);
                    }
                    // Bearer token: panel auth lives in localStorage, so
                    // DownloadManager could never send it — this fetch can.
                    String token = ApiClient.token(MainActivity.this);
                    if (token != null && !token.isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + token);
                    }
                    conn.connect();
                    int code = conn.getResponseCode();
                    String contentType = conn.getContentType();
                    if (contentType != null && !contentType.isEmpty()) {
                        mime = contentType.split(";", 2)[0].trim();
                    }
                    if (code == 401 || code == 403) {
                        problem = "denied";
                    } else if (code == 404) {
                        problem = "missing";
                    } else if (code < 200 || code >= 300) {
                        problem = "server:" + code;
                    } else if (contentType != null
                            && contentType.toLowerCase(Locale.ROOT).contains("text/html")
                            && isPanelDownloadPath(url)) {
                        // SPA fallback = file is gone from the server
                        // (Railway redeploy wipes ephemeral-disk files).
                        problem = "missing";
                    }
                    if (problem == null) {
                        String disp = conn.getHeaderField("Content-Disposition");
                        String fromHeader = fileNameFromDisposition(disp, null);
                        if (fromHeader != null && !fromHeader.isEmpty()) {
                            fileName = fromHeader;
                        } else if (suggestedName != null && !suggestedName.isEmpty()) {
                            fileName = suggestedName;
                        } else {
                            fileName = URLUtil.guessFileName(url, contentDisposition, mime);
                        }
                        final String progressName = fileName;
                        final long totalBytes = conn.getContentLengthLong();
                        postDownloadProgress(progressId, progressName, 0, totalBytes);
                        savedUri = streamToDownloads(fileName, mime, conn.getInputStream(),
                                totalBytes, new ProgressListener() {
                            private long lastAt = 0;
                            @Override
                            public void onProgress(long done, long total) {
                                long now = System.currentTimeMillis();
                                // Throttle: at most ~2 updates/second,
                                // plus the final 100% update.
                                if (now - lastAt < 500 && done < total) return;
                                lastAt = now;
                                postDownloadProgress(progressId, progressName, done, total);
                            }
                        });
                        if (savedUri == null) problem = "write";
                    }
                } catch (Exception e) {
                    problem = "network";
                } finally {
                    if (conn != null) conn.disconnect();
                }
                final String err = problem;
                final String name = fileName;
                final String type = mime;
                final Uri saved = savedUri;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        cancelDownloadProgress(progressId);
                        if (err == null) {
                            Toast.makeText(MainActivity.this,
                                    "Download ho gaya: " + name,
                                    Toast.LENGTH_LONG).show();
                            notifyDownloadComplete(name, saved, type);
                        } else {
                            String msg;
                            if ("missing".equals(err)) {
                                msg = "Ye file server par nahi mili — admin ko dobara upload karni hogi.";
                            } else if ("denied".equals(err)) {
                                msg = "Login khatam ho gaya hai — dobara login karein, phir download karein.";
                            } else if ("network".equals(err)) {
                                msg = "Internet/server se connect nahi ho saka — dobara try karein.";
                            } else if ("write".equals(err)) {
                                msg = "File save nahi ho saki — phone storage check karein.";
                            } else {
                                msg = "Download nahi ho saka (" + err + ") — dobara try karein.";
                            }
                            Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
                            notifyDownloadFailed(name, msg);
                        }
                    }
                });
            }
        }).start();
    }

    /** Bytes streamed so far, reported to the progress notification. */
    private interface ProgressListener {
        void onProgress(long done, long total);
    }

    /** Streams the response body into the public Downloads folder. Returns the saved Uri, or null. */
    private Uri streamToDownloads(String fileName, String mimeType, InputStream in,
            long totalBytes, ProgressListener listener) {
        if (in == null) return null;
        String name = (fileName == null || fileName.isEmpty())
                ? "a4chand_" + System.currentTimeMillis() : fileName;
        String mime = (mimeType == null || mimeType.isEmpty())
                ? "application/octet-stream" : mimeType;
        Uri uri = null;
        OutputStream os = null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
                cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                cv.put(MediaStore.Downloads.IS_PENDING, 1);
                uri = getContentResolver().insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri == null) return null;
                os = getContentResolver().openOutputStream(uri);
                if (os == null) return null;
                copyStream(in, os, totalBytes, listener);
                os.close();
                os = null;
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(uri, done, null, null);
                return uri;
            } else {
                java.io.File dir = Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists()) dir.mkdirs();
                java.io.File file = uniqueDownloadFile(dir, name);
                os = new java.io.FileOutputStream(file);
                copyStream(in, os, totalBytes, listener);
                os.close();
                os = null;
                return Uri.fromFile(file);
            }
        } catch (Exception e) {
            try {
                if (os != null) os.close();
            } catch (Exception ignored) { }
            try {
                if (uri != null) getContentResolver().delete(uri, null, null);
            } catch (Exception ignored) { }
            return null;
        } finally {
            try {
                in.close();
            } catch (Exception ignored) { }
        }
    }

    private static void copyStream(InputStream in, OutputStream os,
            long total, ProgressListener listener) throws IOException {
        byte[] buf = new byte[8192];
        int n;
        long done = 0;
        while ((n = in.read(buf)) != -1) {
            os.write(buf, 0, n);
            done += n;
            if (listener != null) listener.onProgress(done, total);
        }
        os.flush();
    }

    /** Progress line for a download — pure string logic, JVM-tested. */
    static String downloadProgressText(long done, long total) {
        if (total > 0) {
            int pct = downloadProgressPct(done, total);
            return formatMb(done) + " / " + formatMb(total) + " (" + pct + "%)";
        }
        return formatMb(done) + " download ho raha hai…";
    }

    /** 0-100 progress, or -1 when the total size is unknown. Pure logic. */
    static int downloadProgressPct(long done, long total) {
        if (total <= 0) return -1;
        return (int) Math.min(100, (done * 100) / total);
    }

    /** Ongoing download progress notification (1.17) — "X.X MB / Y.Y MB (NN%)". */
    private void postDownloadProgress(int id, String fileName, long done, long total) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
            int pct = downloadProgressPct(done, total);
            Notification.Builder b = new Notification.Builder(this, PanelApp.CHANNEL_DOWNLOADS)
                    .setSmallIcon(android.R.drawable.stat_sys_download)
                    .setContentTitle("Download ho raha hai: " + fileName)
                    .setContentText(downloadProgressText(done, total))
                    .setOngoing(true)
                    .setOnlyAlertOnce(true);
            if (pct >= 0) b.setProgress(100, pct, false);
            else b.setProgress(0, 0, true);
            NotificationManager nm =
                    (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(id, b.build());
        } catch (Exception ignored) { }
    }

    /** Indeterminate ongoing progress (blob/base64 downloads, whose size
     *  is only known after the in-page fetch finishes). */
    private void postDownloadProgressIndeterminate(int id, String fileName) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
            Notification n = new Notification.Builder(this, PanelApp.CHANNEL_DOWNLOADS)
                    .setSmallIcon(android.R.drawable.stat_sys_download)
                    .setContentTitle("Download ho raha hai: " + fileName)
                    .setContentText("Download ho raha hai…")
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .setProgress(0, 0, true)
                    .build();
            NotificationManager nm =
                    (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(id, n);
        } catch (Exception ignored) { }
    }

    /** Failure notification for a download — the shade shows the reason,
     *  so a failed download is visible even when the toast is missed. */
    private void notifyDownloadFailed(String fileName, String reason) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
            int id = DOWNLOAD_NOTIF_ID.incrementAndGet();
            Notification n = new Notification.Builder(this, PanelApp.CHANNEL_DOWNLOADS)
                    .setSmallIcon(android.R.drawable.stat_notify_error)
                    .setContentTitle("Download nahi ho saka: " + fileName)
                    .setContentText(reason)
                    .setAutoCancel(true)
                    .build();
            NotificationManager nm =
                    (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(id, n);
        } catch (Exception ignored) { }
    }

    private void cancelDownloadProgress(int id) {
        try {
            NotificationManager nm =
                    (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(id);
        } catch (Exception ignored) { }
    }

    private static String formatMb(long bytes) {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) {
            return String.format(Locale.US, "%.1f KB", bytes / 1024.0);
        }
        return String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0));
    }

    /** Completion notification for a finished download — tap opens the file (or the Downloads list). */
    private void notifyDownloadComplete(String fileName, Uri fileUri, String mimeType) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
            Intent view;
            if (fileUri != null && "content".equals(fileUri.getScheme())) {
                view = new Intent(Intent.ACTION_VIEW);
                view.setDataAndType(fileUri,
                        mimeType != null ? mimeType : "application/octet-stream");
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_ACTIVITY_NEW_TASK);
            } else {
                view = new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS);
                view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            }
            int id = DOWNLOAD_NOTIF_ID.incrementAndGet();
            PendingIntent pi = PendingIntent.getActivity(this, id, view,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification n = new Notification.Builder(this, PanelApp.CHANNEL_DOWNLOADS)
                    .setSmallIcon(android.R.drawable.stat_sys_download_done)
                    .setContentTitle("Download ho gaya: " + fileName)
                    .setContentText("Downloads folder mein save ho gaya — kholne ke liye tap karein.")
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .build();
            NotificationManager nm =
                    (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(id, n);
        } catch (Exception ignored) { }
    }

    /** Fetch a blob: URL in-page, hand the bytes to the DownloadBridge. */
    private void downloadBlob(final String blobUrl, final String contentDisposition,
            final String mimetype) {
        if (webView == null) return;
        String fileName = URLUtil.guessFileName(blobUrl, contentDisposition, mimetype);
        String safeName = fileName.replace("'", "\\'").replace("\n", "");
        String js = "(function(){"
                + "fetch('" + blobUrl.replace("'", "\\'") + "')"
                + ".then(function(r){return r.blob();})"
                + ".then(function(b){var fr=new FileReader();"
                + "fr.onload=function(){var d=fr.result.split(',')[1];"
                + "window.A4DownloadBridge.saveBase64File('" + safeName + "',d,'"
                + (mimetype != null ? mimetype : "") + "');};"
                + "fr.onerror=function(){window.A4DownloadBridge.saveBase64File('','', '');};"
                + "fr.readAsDataURL(b);})"
                + ".catch(function(){window.A4DownloadBridge.saveBase64File('','', '');});"
                + "})();";
        webView.evaluateJavascript(js, null);
    }

    private void startNotifyService() {
        try {
            Intent i = new Intent(this, NotifyService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(i);
            } else {
                startService(i);
            }
        } catch (Exception ignored) { }
    }

    private void requestNeededPermissions() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        ArrayList<String> perms = new ArrayList<>();
        perms.add(Manifest.permission.CAMERA);
        perms.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS);
            perms.add(Manifest.permission.READ_MEDIA_IMAGES);
            perms.add(Manifest.permission.READ_MEDIA_VIDEO);
            perms.add(Manifest.permission.READ_MEDIA_AUDIO);
        } else {
            perms.add(Manifest.permission.READ_EXTERNAL_STORAGE);
            perms.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        }
        ArrayList<String> missing = new ArrayList<>();
        for (String p : perms) {
            if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                missing.add(p);
            }
        }
        if (!missing.isEmpty()) {
            requestPermissions(missing.toArray(new String[0]), REQ_PERMISSIONS);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_DOWNLOAD_PERMISSION) {
            // Held download (Android 8/9): storage granted -> start it.
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED
                    && pendingDownloadUrl != null) {
                runAuthenticatedDownload(pendingDownloadUrl, "A4CHAND-Jaanji",
                        pendingDownloadDisposition, pendingDownloadMimeType,
                        pendingDownloadSuggestedName);
            } else {
                Toast.makeText(this,
                        "Storage permission ke baghair download nahi ho sakta.",
                        Toast.LENGTH_LONG).show();
            }
            pendingDownloadUrl = null;
            pendingDownloadDisposition = null;
            pendingDownloadMimeType = null;
            pendingDownloadSuggestedName = null;
            return;
        }
        if (requestCode == REQ_PERMISSIONS && pendingPermissionRequest != null) {
            PermissionRequest req = pendingPermissionRequest;
            pendingPermissionRequest = null;
            java.util.ArrayList<String> granted = new java.util.ArrayList<>();
            for (String r : req.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)
                        && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) granted.add(r);
                else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)
                        && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) granted.add(r);
            }
            if (!granted.isEmpty()) req.grant(granted.toArray(new String[0]));
            else {
                req.deny();
                Toast.makeText(this, "Camera / Microphone band hai — Settings me Allow karein, phir dobara try karein.", Toast.LENGTH_LONG).show();
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER && fileChooserCallback != null) {
            ValueCallback<Uri[]> cb = fileChooserCallback;
            fileChooserCallback = null;
            Uri[] result = null;
            if (resultCode == Activity.RESULT_OK) {
                if (data != null && data.getData() != null) {
                    result = new Uri[]{data.getData()};
                } else if (data != null && data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    result = new Uri[n];
                    for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
                } else if (cameraPhotoUri != null) {
                    result = new Uri[]{cameraPhotoUri};
                }
            }
            cb.onReceiveValue(result);
            cameraPhotoUri = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
