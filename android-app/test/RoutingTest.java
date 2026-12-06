package com.a4chand.jaanji;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * JVM unit-style check for NotifyService's routing decision (the pure
 * static part — no Android runtime needed). Run after the APK build:
 *   javac -cp <android.jar>:<build/classes> -d <build/test-classes> RoutingTest.java
 *   java  -cp <android.jar>:<build/classes>:<build/test-classes> \
 *         com.a4chand.jaanji.RoutingTest
 * Exits non-zero on any failure. Does NOT test on a device: polling,
 * token bridging, and actual notification delivery need a phone.
 */
public class RoutingTest {

    private static int failures = 0;

    private static void check(String name, Object got, Object want) {
        if (want == null ? got == null : want.equals(got)) {
            System.out.println("PASS " + name + " -> " + got);
        } else {
            failures++;
            System.out.println("FAIL " + name + " -> got " + got + ", want " + want);
        }
    }

    public static void main(String[] args) throws Exception {
        // Direct routing checks (section, kind) -> channel / actions.
        check("chat msg channel",
                NotifyService.routeChannel("chat-v2", "chat_v2_message"),
                PanelApp.CHANNEL_MSGS);
        check("chat msg actions",
                NotifyService.routeWithActions("chat-v2", "chat_v2_message"), true);
        check("admin channel",
                NotifyService.routeChannel("admin", "order_update"),
                PanelApp.CHANNEL_ADMIN);
        check("admin actions",
                NotifyService.routeWithActions("admin", "order_update"), false);
        check("slots channel",
                NotifyService.routeChannel("slots", "slot_update"),
                PanelApp.CHANNEL_ADMIN);
        check("editors channel",
                NotifyService.routeChannel("editors", "editor_added"),
                PanelApp.CHANNEL_ADMIN);
        check("draft order channel",
                NotifyService.routeChannel("orders", "draft_order"),
                PanelApp.CHANNEL_ADMIN);
        check("call channel",
                NotifyService.routeChannel("chat-v2", "call"),
                PanelApp.CHANNEL_CALLS);
        check("call actions",
                NotifyService.routeWithActions("chat-v2", "call"), false);
        check("chat msg w/o section channel",
                NotifyService.routeChannel("", "chat_v2_message"),
                PanelApp.CHANNEL_MSGS);
        check("chat msg w/o section actions",
                NotifyService.routeWithActions("", "chat_v2_message"), true);

        // Deep links (1.17): tapping a fan-out notification opens the
        // page it belongs to, not just the panel home.
        String base = "https://money-is-everything.up.railway.app";
        check("campaign-ready opens campaign",
                NotifyService.routeOpenUrl("auto-editors", "campaign-ready", 12),
                base + "/auto-editor-storage?campaign=12");
        check("campaign-saved opens campaign",
                NotifyService.routeOpenUrl("auto-editors", "campaign-saved", 7),
                base + "/auto-editor-storage?campaign=7");
        check("campaign-ready w/o id opens storage",
                NotifyService.routeOpenUrl("auto-editors", "campaign-ready", 0),
                base + "/auto-editor-storage");
        check("drive connected opens drive-connect",
                NotifyService.routeOpenUrl("drive", "drive_connected", 3),
                base + "/drive-connect");
        check("drive disconnected opens drive-connect",
                NotifyService.routeOpenUrl("drive", "drive_disconnected", 3),
                base + "/drive-connect");
        check("editors upload opens editors",
                NotifyService.routeOpenUrl("editors", "editors_upload", 5),
                base + "/editors");
        check("editors delete opens editors",
                NotifyService.routeOpenUrl("editors", "editors_delete", 5),
                base + "/editors");
        check("slot upload opens new slots",
                NotifyService.routeOpenUrl("slots", "slot_upload", 9),
                base + "/slots-items");
        check("slot delete opens new slots",
                NotifyService.routeOpenUrl("slots", "slot_delete", 9),
                base + "/slots-items");
        check("approved slot upload opens approved",
                NotifyService.routeOpenUrl("approved-slots", "approved_slot_upload", 9),
                base + "/approved-slots");
        check("slot moved opens approved",
                NotifyService.routeOpenUrl("slots", "slot_moved_to_approved", 9),
                base + "/approved-slots");
        check("draft shared opens draft orders",
                NotifyService.routeOpenUrl("draft-orders", "draft_order_shared", 4),
                base + "/draft-orders");
        check("channel post opens channels",
                NotifyService.routeOpenUrl("channels", "channel_post", 2),
                base + "/channels");
        check("call row opens chat v2",
                NotifyService.routeOpenUrl("chat-v2", "chat_v2_call", 42),
                base + "/chat-v2/index.html");
        check("unknown kind falls back to section",
                NotifyService.routeOpenUrl("editors", "something_new", 1),
                base + "/editors");
        check("unknown kind+section opens home",
                NotifyService.routeOpenUrl("mystery", "something_new", 1), null);

        // Reply-spinner fix (2026-12-02): the id ReplyReceiver cancels
        // must be exactly the id NotifyService posted with, and unique
        // per message so each notification's Reply targets its own intent.
        check("notifyId deterministic",
                NotifyService.notifyIdFor("SAIM", "hi", "42"),
                NotifyService.notifyIdFor("SAIM", "hi", "42"));
        check("notifyId differs per message",
                NotifyService.notifyIdFor("SAIM", "hi", "42")
                        != NotifyService.notifyIdFor("SAIM", "jiiii", "42"), true);
        check("notifyId differs per chat",
                NotifyService.notifyIdFor("SAIM", "hi", "42")
                        != NotifyService.notifyIdFor("SAIM", "hi", "43"), true);
        check("notifyId matches notify() id formula",
                NotifyService.notifyIdFor("SAIM", "hi", "42"),
                ("SAIM" + "hi" + "42").hashCode());
        check("notifyId null chatId safe",
                NotifyService.notifyIdFor("SAIM", "hi", null),
                ("SAIM" + "hi").hashCode());

        // Sample panel inbox payload -> same routing the service applies.
        String payload = "{"
                + "\"unreadCount\":3,"
                + "\"notifications\":["
                + "{\"id\":101,\"actorName\":\"Aymen\",\"section\":\"chat-v2\","
                + "\"kind\":\"chat_v2_message\",\"title\":\"Aymen\","
                + "\"body\":\"salam, order ready hai\",\"refType\":\"conversation\","
                + "\"refId\":42,\"isRead\":false},"
                + "{\"id\":102,\"section\":\"admin\",\"kind\":\"announcement\","
                + "\"title\":\"Admin\",\"body\":\"New slot added\",\"refId\":0,"
                + "\"isRead\":false},"
                + "{\"id\":103,\"section\":\"slots\",\"kind\":\"slot_update\","
                + "\"title\":\"Slots\",\"body\":\"Slot price changed\",\"refId\":7,"
                + "\"isRead\":true}"
                + "]}";
        JSONObject root = new JSONObject(payload);
        JSONArray notifs = root.optJSONArray("notifications");
        check("payload count", notifs.length(), 3);
        check("payload row 1 channel",
                NotifyService.routeChannel(
                        notifs.getJSONObject(0).optString("section", ""),
                        notifs.getJSONObject(0).optString("kind", "")),
                PanelApp.CHANNEL_MSGS);
        check("payload row 1 title is sender",
                notifs.getJSONObject(0).optString("title", ""), "Aymen");
        check("payload row 1 body is preview",
                notifs.getJSONObject(0).optString("body", ""),
                "salam, order ready hai");
        check("payload row 1 refId is conversation",
                notifs.getJSONObject(0).optLong("refId", 0), 42L);
        check("payload row 2 channel",
                NotifyService.routeChannel(
                        notifs.getJSONObject(1).optString("section", ""),
                        notifs.getJSONObject(1).optString("kind", "")),
                PanelApp.CHANNEL_ADMIN);
        check("payload row 3 is read (skipped by service)",
                notifs.getJSONObject(2).optBoolean("isRead", false), true);

        // Sender-DP avatar URL resolution (1.18): relative panel URLs
        // resolve against the panel base URL, absolute URLs pass through,
        // anything else is null (no large icon, app icon stays).
        check("avatar relative /uploads resolves",
                NotifyService.resolveAvatarUrl("/uploads/abc.png"),
                Config.BACKEND_URL + "/uploads/abc.png");
        check("avatar relative media resolves",
                NotifyService.resolveAvatarUrl("/api/chat-v2/media/x.jpg"),
                Config.BACKEND_URL + "/api/chat-v2/media/x.jpg");
        check("avatar absolute https passes through",
                NotifyService.resolveAvatarUrl("https://example.com/dp.png"),
                "https://example.com/dp.png");
        check("avatar null -> null",
                NotifyService.resolveAvatarUrl(null) == null, true);
        check("avatar empty -> null",
                NotifyService.resolveAvatarUrl("") == null, true);
        check("avatar blank -> null",
                NotifyService.resolveAvatarUrl("   ") == null, true);
        check("avatar bare relative -> null",
                NotifyService.resolveAvatarUrl("uploads/abc.png") == null, true);

        if (failures > 0) {
            System.out.println(failures + " FAILURES");
            System.exit(1);
        }
        System.out.println("ALL ROUTING CHECKS PASSED");
    }
}
