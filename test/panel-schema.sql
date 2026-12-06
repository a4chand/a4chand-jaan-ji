-- A4CHAND Jaan ji (main panel) schema for a fresh test DB. Copied from the clone schema (same-to-same core tables); Drive columns are added by the api-server ensure functions on boot.
-- Transcribed from the bundled drizzle schema in api-server/index.mjs
-- (lines 70611-70907 core tables; ensure* DDL lines 72687-73460).
-- The original project folder has no lib/db, package.json or drizzle-kit,
-- so drizzle push is not available locally; this SQL is the equivalent.

CREATE TABLE IF NOT EXISTS "users" (
  "id" serial PRIMARY KEY NOT NULL,
  "email" text NOT NULL UNIQUE,
  "password" text NOT NULL,
  "name" text NOT NULL,
  "avatar_url" text,
  "role" text NOT NULL DEFAULT 'user',
  "admin_level" text,
  "daily_order_limit" integer,
  "approved" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "panels" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "name" text NOT NULL,
  "api_url" text NOT NULL,
  "api_key" text NOT NULL,
  "panel_type" text NOT NULL DEFAULT 'standard',
  "order_ids" jsonb,
  "min_quantities" jsonb,
  "service_tiers" jsonb,
  "status" text NOT NULL DEFAULT 'active',
  "balance" real,
  "created_by_user_id" integer,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "campaigns" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "user_id" integer,
  "name" text NOT NULL,
  "video_url" text NOT NULL,
  "mode" text NOT NULL DEFAULT 'scheduled',
  "status" text NOT NULL DEFAULT 'pending',
  "approval_status" text NOT NULL DEFAULT 'approved',
  "panel_id" integer,
  "interval_minutes" integer NOT NULL DEFAULT 72,
  "schedule_config_id" integer,
  "schedule_snapshot" jsonb,
  "total_slots" integer NOT NULL DEFAULT 0,
  "completed_slots" integer NOT NULL DEFAULT 0,
  "total_views" integer,
  "delivered_views" integer NOT NULL DEFAULT 0,
  "likes_ratio" real,
  "comments_ratio" real,
  "reposts_ratio" real,
  "shares_ratio" real,
  "saves_ratio" real,
  "next_order_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "order_slots" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "campaign_id" integer NOT NULL,
  "slot_index" integer NOT NULL,
  "scheduled_at" timestamp with time zone NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "views" integer,
  "likes" integer,
  "comments" integer,
  "reposts" integer,
  "shares" integer,
  "saves" integer,
  "panel_id" integer,
  "metric_panel_ids" jsonb,
  "metric_schedule" jsonb,
  "metric_states" jsonb,
  "comment_lines" jsonb,
  "panel_order_id" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "history" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "campaign_id" integer NOT NULL,
  "campaign_name" text NOT NULL,
  "video_url" text NOT NULL,
  "slot_index" integer NOT NULL,
  "placed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "views" integer,
  "likes" integer,
  "comments" integer,
  "reposts" integer,
  "shares" integer,
  "saves" integer,
  "status" text NOT NULL DEFAULT 'completed',
  "panel_name" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "approved_emails" (
  "id" serial PRIMARY KEY NOT NULL,
  "email" text NOT NULL UNIQUE,
  "added_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "bot_safety" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "min_delay" integer NOT NULL DEFAULT 2,
  "max_delay" integer NOT NULL DEFAULT 8,
  "human_mode" boolean NOT NULL DEFAULT false,
  "max_retries" integer NOT NULL DEFAULT 3,
  "slot_order_scheduling_enabled" boolean NOT NULL DEFAULT false,
  "subslots_per_slot" integer NOT NULL DEFAULT 3,
  "show_graph_slot_generator" boolean NOT NULL DEFAULT false,
  "show_organic_slot_generator" boolean NOT NULL DEFAULT false,
  "metric_panel_ids" jsonb NOT NULL DEFAULT '{}',
  "subslot_metric_panel_ids" jsonb NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS "bot_safety_platform_uq" ON "bot_safety" ("platform");

CREATE TABLE IF NOT EXISTS "maintenance_mode" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "enabled" boolean NOT NULL DEFAULT false,
  "default_message" text,
  "custom_message" text,
  "duration" text,
  "blocked_user_ids" jsonb,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "maintenance_mode_platform_uq" ON "maintenance_mode" ("platform");

CREATE TABLE IF NOT EXISTS "admin_settings" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "order_approval_required" boolean NOT NULL DEFAULT false,
  "always_approve" boolean NOT NULL DEFAULT true,
  "allow_custom_interval" boolean NOT NULL DEFAULT true,
  "allow_custom_order_ids" boolean NOT NULL DEFAULT true,
  "allow_bot_safety_edit" boolean NOT NULL DEFAULT true,
  "allow_panel_create" boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS "admin_settings_platform_uq" ON "admin_settings" ("platform");

CREATE TABLE IF NOT EXISTS "user_permissions" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "order_approval_required" boolean,
  "always_approve" boolean,
  "allow_custom_interval" boolean,
  "allow_custom_order_ids" boolean,
  "allow_bot_safety_edit" boolean,
  "allow_panel_create" boolean
);
CREATE UNIQUE INDEX IF NOT EXISTS "user_permissions_user_platform_uq" ON "user_permissions" ("user_id", "platform");

CREATE TABLE IF NOT EXISTS "slot_scheduling_configs" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "user_id" integer NOT NULL,
  "name" text NOT NULL,
  "default_delay_minutes" integer NOT NULL DEFAULT 5,
  "delays_enabled" boolean NOT NULL DEFAULT true,
  "schedule" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "order_submission_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'instagram',
  "user_id" integer NOT NULL,
  "campaign_id" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "order_submission_events_user_created_idx" ON "order_submission_events" ("user_id", "created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "order_submission_events_campaign_id_idx" ON "order_submission_events" ("campaign_id");

-- Boot ensure* tables (the server also creates these itself at startup).
CREATE TABLE IF NOT EXISTS "editors_items" (
  "id" serial PRIMARY KEY NOT NULL,
  "platform" text NOT NULL DEFAULT 'other',
  "title" text NOT NULL,
  "icon_url" text,
  "apk_url" text,
  "apk_name" text,
  "video_url" text,
  "video_name" text,
  "website_link" text,
  "created_by_user_id" integer,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS "slots_items" (
  "id" serial PRIMARY KEY NOT NULL,
  "title" text NOT NULL,
  "image_url" text,
  "image_name" text,
  "script" text NOT NULL DEFAULT '',
  "created_by_user_id" integer,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS "approved_slots_items" (
  "id" serial PRIMARY KEY NOT NULL,
  "title" text NOT NULL,
  "image_url" text,
  "image_name" text,
  "script" text NOT NULL DEFAULT '',
  "created_by_user_id" integer,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS "draft_orders" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL,
  "campaign_name" text NOT NULL,
  "payload" text NOT NULL DEFAULT '{}',
  "visibility" text NOT NULL DEFAULT 'private',
  "shared_user_ids" text NOT NULL DEFAULT '[]',
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS "panel_notifications" (
  "id" serial PRIMARY KEY NOT NULL,
  "recipient_user_id" integer NOT NULL,
  "actor_user_id" integer,
  "actor_name" text NOT NULL DEFAULT '',
  "actor_avatar" text,
  "section" text NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL DEFAULT '',
  "item_name" text NOT NULL DEFAULT '',
  "ref_type" text NOT NULL DEFAULT '',
  "ref_id" integer,
  "dedupe_key" text UNIQUE,
  "is_read" boolean NOT NULL DEFAULT false,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

-- Chat V2 tables (verbatim from ensureChatV2 in api-server/index.mjs).
CREATE TABLE IF NOT EXISTS "chat_v2_conversations" (
  "id" serial PRIMARY KEY NOT NULL,
  "type" text DEFAULT 'dm' NOT NULL,
  "title" text,
  "bio" text,
  "dp_url" text,
  "created_by" integer,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "chat_v2_conversation_members" (
  "id" serial PRIMARY KEY NOT NULL,
  "conversation_id" integer NOT NULL,
  "user_id" integer NOT NULL,
  "role" text DEFAULT 'member' NOT NULL,
  "joined_at" timestamp with time zone DEFAULT now() NOT NULL,
  UNIQUE ("conversation_id", "user_id")
);
CREATE TABLE IF NOT EXISTS "chat_v2_messages" (
  "id" serial PRIMARY KEY NOT NULL,
  "conversation_id" integer NOT NULL,
  "sender_id" integer NOT NULL,
  "body" text DEFAULT '' NOT NULL,
  "media_type" text DEFAULT 'text' NOT NULL,
  "media_url" text,
  "media_size" integer,
  "view_once" boolean DEFAULT false NOT NULL,
  "duration_sec" integer,
  "status" text DEFAULT 'sent' NOT NULL,
  "is_deleted_for_me" jsonb DEFAULT '[]' NOT NULL,
  "viewed_once_by" jsonb DEFAULT '[]' NOT NULL,
  "deleted_for_everyone" boolean DEFAULT false NOT NULL,
  "edited" boolean DEFAULT false NOT NULL,
  "edited_at" timestamp with time zone,
  "reply_to" integer,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "chat_v2_typing" (
  "conversation_id" integer NOT NULL,
  "user_id" integer NOT NULL,
  "state" text DEFAULT 'typing' NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("conversation_id", "user_id")
);
CREATE TABLE IF NOT EXISTS "chat_v2_message_reads" (
  "id" serial PRIMARY KEY NOT NULL,
  "message_id" integer NOT NULL,
  "user_id" integer NOT NULL,
  "read_at" timestamp with time zone DEFAULT now() NOT NULL,
  UNIQUE ("message_id", "user_id")
);
CREATE TABLE IF NOT EXISTS "chat_v2_status" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL,
  "media_url" text,
  "caption" text DEFAULT '' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "chat_v2_calls" (
  "id" serial PRIMARY KEY NOT NULL,
  "conversation_id" integer,
  "caller_id" integer NOT NULL,
  "callee_id" integer,
  "kind" text DEFAULT 'audio' NOT NULL,
  "status" text DEFAULT 'missed' NOT NULL,
  "offer_sdp" text,
  "answer_sdp" text,
  "ice_candidates" jsonb DEFAULT '[]' NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ended_at" timestamp with time zone
);
CREATE TABLE IF NOT EXISTS "chat_v2_channels" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "created_by" integer,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "chat_v2_channel_messages" (
  "id" serial PRIMARY KEY NOT NULL,
  "channel_id" integer NOT NULL,
  "sender_id" integer NOT NULL,
  "body" text DEFAULT '' NOT NULL,
  "media_type" text DEFAULT 'text' NOT NULL,
  "media_url" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "chat_v2_favorites" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL,
  "conversation_id" integer NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  UNIQUE ("user_id", "conversation_id")
);
CREATE TABLE IF NOT EXISTS "chat_v2_devices" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL,
  "fcm_token" text NOT NULL UNIQUE,
  "platform" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "chat_v2_presence" (
  "user_id" integer PRIMARY KEY NOT NULL,
  "last_seen" timestamp with time zone DEFAULT now() NOT NULL,
  "is_online" boolean DEFAULT false NOT NULL
);
CREATE TABLE IF NOT EXISTS "chat_v2_contacts" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL,
  "peer_id" integer NOT NULL,
  "custom_name" text DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  UNIQUE ("user_id", "peer_id")
);
CREATE TABLE IF NOT EXISTS "chat_v2_blocks" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL,
  "blocked_user_id" integer NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  UNIQUE ("user_id", "blocked_user_id")
);
CREATE TABLE IF NOT EXISTS "chat_v2_pins" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_id" integer NOT NULL,
  "conversation_id" integer NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  UNIQUE ("user_id", "conversation_id")
);
