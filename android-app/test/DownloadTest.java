package com.a4chand.jaanji;

/**
 * JVM unit-style checks for the 1.16 download fix's pure static
 * helpers (no Android runtime needed — same pattern as RoutingTest).
 * Run after the APK build:
 *   javac -cp <android.jar>:<build/classes> -d <build/test-classes> DownloadTest.java
 *   java  -cp <android.jar>:<build/classes>:<build/test-classes> \
 *         com.a4chand.jaanji.DownloadTest
 * Exits non-zero on any failure. The actual network fetch + MediaStore
 * write can only be verified on a real phone.
 */
public class DownloadTest {

    private static int failures = 0;

    private static void check(String name, Object got, Object want) {
        if (java.util.Objects.equals(got, want)) {
            System.out.println("PASS " + name + " -> " + got);
        } else {
            failures++;
            System.out.println("FAIL " + name + " -> got " + got + ", want " + want);
        }
    }

    public static void main(String[] args) throws Exception {
        String host = "money-is-everything.up.railway.app";

        // Editors APKs + other /uploads/ files are downloads.
        check("uploads apk",
                MainActivity.isDownloadableFile(host, "/uploads/abc123.apk"), true);
        check("uploads apk uppercase ext",
                MainActivity.isDownloadableFile(host, "/uploads/ABC123.APK"), true);
        check("uploads zip",
                MainActivity.isDownloadableFile(host, "/uploads/file.zip"), true);
        check("uploads png icon",
                MainActivity.isDownloadableFile(host, "/uploads/icon.png"), true);
        check("uploads mp4",
                MainActivity.isDownloadableFile(host, "/uploads/tutorial.mp4"), true);

        // Storage videos (Auto Editor outputs) are downloads now —
        // 1.16 root cause #2: previously they fell through to plain
        // WebView navigation and only played inline.
        check("outputs mp4",
                MainActivity.isDownloadableFile(host, "/auto-editor-app/outputs/video_1.mp4"), true);
        check("outputs webm",
                MainActivity.isDownloadableFile(host, "/auto-editor-app/outputs/v.webm"), true);
        check("outputs mov",
                MainActivity.isDownloadableFile(host, "/auto-editor-app/outputs/v.mov"), true);

        // ...but only video extensions under /outputs/ — the editor
        // page itself and its API must keep loading in the WebView.
        check("outputs page not download",
                MainActivity.isDownloadableFile(host, "/auto-editor-app/"), false);
        check("outputs api not download",
                MainActivity.isDownloadableFile(host, "/auto-editor-app/api/campaigns"), false);
        check("outputs json not download",
                MainActivity.isDownloadableFile(host, "/auto-editor-app/outputs/list.json"), false);
        check("outputs mkv",
                MainActivity.isDownloadableFile(host, "/auto-editor-app/outputs/v.mkv"), true);

        // 1.17: /uploads/ takes ANY uploaded file with an extension
        // (gif/audio/docs/anything) — only pages are excluded.
        check("uploads gif",
                MainActivity.isDownloadableFile(host, "/uploads/pic.gif"), true);
        check("uploads svg",
                MainActivity.isDownloadableFile(host, "/uploads/icon.svg"), true);
        check("uploads mp3",
                MainActivity.isDownloadableFile(host, "/uploads/voice.mp3"), true);
        check("uploads docx",
                MainActivity.isDownloadableFile(host, "/uploads/file.docx"), true);
        check("uploads html not download",
                MainActivity.isDownloadableFile(host, "/uploads/page.html"), false);
        check("uploads nested file",
                MainActivity.isDownloadableFile(host, "/uploads/a/b/c.apk"), true);

        // Panel pages are never downloads.
        check("panel page not download",
                MainActivity.isDownloadableFile(host, "/auto-editors"), false);
        check("panel root not download",
                MainActivity.isDownloadableFile(host, "/"), false);
        check("uploads dir not download",
                MainActivity.isDownloadableFile(host, "/uploads/"), false);
        check("uploads no ext not download",
                MainActivity.isDownloadableFile(host, "/uploads/README"), false);

        // Other hosts are never panel downloads.
        check("other host not download",
                MainActivity.isDownloadableFile("example.com", "/uploads/x.apk"), false);
        check("null host not download",
                MainActivity.isDownloadableFile(null, "/uploads/x.apk"), false);
        check("null path not download",
                MainActivity.isDownloadableFile(host, null), false);

        // Content-Disposition file names.
        check("disposition quoted",
                MainActivity.fileNameFromDisposition(
                        "attachment; filename=\"my video.mp4\"", null), "my video.mp4");
        check("disposition bare",
                MainActivity.fileNameFromDisposition(
                        "attachment; filename=editor.apk", null), "editor.apk");
        check("disposition rfc5987",
                MainActivity.fileNameFromDisposition(
                        "attachment; filename*=UTF-8''video%201.mp4", null), "video 1.mp4");
        check("disposition none falls back",
                MainActivity.fileNameFromDisposition(null, "fallback.apk"), "fallback.apk");
        check("disposition empty falls back",
                MainActivity.fileNameFromDisposition("attachment", "fallback.apk"), "fallback.apk");

        // Download progress text + pct (2026-12-05, fix 2).
        check("progress pct half",
                MainActivity.downloadProgressPct(500, 1000), 50);
        check("progress pct zero total",
                MainActivity.downloadProgressPct(500, 0), -1);
        check("progress pct capped",
                MainActivity.downloadProgressPct(1500, 1000), 100);
        check("progress text mb",
                MainActivity.downloadProgressText(5242880L, 10485760L), "5.0 MB / 10.0 MB (50%)");
        check("progress text unknown total",
                MainActivity.downloadProgressText(524288L, -1), "512.0 KB download ho raha hai…");
        check("progress text zero",
                MainActivity.downloadProgressText(0, 10485760L), "0 B / 10.0 MB (0%)");

        // Open-in-app picker (2026-12-05, fix 3).
        java.util.List<MainActivity.AppCandidate> ig = new java.util.ArrayList<>();
        ig.add(new MainActivity.AppCandidate("com.android.chrome", "Chrome"));
        ig.add(new MainActivity.AppCandidate("com.instagram.android", "Instagram"));
        check("pick instagram skips chrome",
                MainActivity.pickOpenInApp(ig, "com.a4chand.jaanji").pkg, "com.instagram.android");
        check("pick instagram label",
                MainActivity.pickOpenInApp(ig, "com.a4chand.jaanji").label, "Instagram");
        java.util.List<MainActivity.AppCandidate> browsersOnly = new java.util.ArrayList<>();
        browsersOnly.add(new MainActivity.AppCandidate("com.android.chrome", "Chrome"));
        browsersOnly.add(new MainActivity.AppCandidate("org.mozilla.firefox", "Firefox"));
        check("pick none when only browsers",
                MainActivity.pickOpenInApp(browsersOnly, "com.a4chand.jaanji"), null);
        check("pick null list",
                MainActivity.pickOpenInApp(null, "com.a4chand.jaanji"), null);
        java.util.List<MainActivity.AppCandidate> ownFirst = new java.util.ArrayList<>();
        ownFirst.add(new MainActivity.AppCandidate("com.a4chand.jaanji", "A4CHAND"));
        ownFirst.add(new MainActivity.AppCandidate("com.google.android.youtube", "YouTube"));
        check("pick skips own package",
                MainActivity.pickOpenInApp(ownFirst, "com.a4chand.jaanji").pkg,
                "com.google.android.youtube");
        java.util.List<MainActivity.AppCandidate> emptyLabel = new java.util.ArrayList<>();
        emptyLabel.add(new MainActivity.AppCandidate("com.zhiliaoapp.musically", ""));
        check("pick empty label falls back to pkg",
                MainActivity.pickOpenInApp(emptyLabel, "com.a4chand.jaanji").label,
                "com.zhiliaoapp.musically");

        if (failures > 0) {
            System.out.println(failures + " FAILURES");
            System.exit(1);
        }
        System.out.println("ALL DOWNLOAD CHECKS PASSED");
    }
}
