CREATE TABLE `boards` (
  `id` text PRIMARY KEY NOT NULL,
  `title` text NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  `archived_at` text
);
--> statement-breakpoint
CREATE INDEX `boards_archived_at_idx` ON `boards` (`archived_at`);--> statement-breakpoint
CREATE TABLE `board_members` (
  `board_id` text NOT NULL,
  `user_id` text NOT NULL,
  `role` text NOT NULL,
  `created_at` text NOT NULL,
  PRIMARY KEY (`board_id`, `user_id`),
  FOREIGN KEY (`board_id`) REFERENCES `boards` (`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `board_members_user_id_idx` ON `board_members` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `board_members_single_owner_idx` ON `board_members` (`board_id`) WHERE `role` = 'owner';--> statement-breakpoint
CREATE TABLE `lists` (
  `id` text PRIMARY KEY NOT NULL,
  `board_id` text NOT NULL,
  `title` text NOT NULL,
  `position` real NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  `archived_at` text,
  FOREIGN KEY (`board_id`) REFERENCES `boards` (`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `lists_board_id_idx` ON `lists` (`board_id`, `archived_at`, `position`);--> statement-breakpoint
CREATE TABLE `cards` (
  `id` text PRIMARY KEY NOT NULL,
  `list_id` text NOT NULL,
  `title` text NOT NULL,
  `description` text NOT NULL,
  `position` real NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  `archived_at` text,
  FOREIGN KEY (`list_id`) REFERENCES `lists` (`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `cards_list_id_idx` ON `cards` (`list_id`, `archived_at`, `position`);
