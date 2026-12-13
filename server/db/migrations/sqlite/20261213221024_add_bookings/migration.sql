CREATE TABLE `bookings` (
	`id` text PRIMARY KEY,
	`group_id` text NOT NULL,
	`event_id` text,
	`event_name` text DEFAULT '' NOT NULL,
	`host_id` text NOT NULL,
	`starts_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	`guest_name` text NOT NULL,
	`guest_email` text NOT NULL,
	`other_guests` text DEFAULT '[]' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'confirmed' NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_bookings_event_id_booking_events_id_fk` FOREIGN KEY (`event_id`) REFERENCES `booking_events`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_bookings_host_id_users_id_fk` FOREIGN KEY (`host_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `bookings_host_time_idx` ON `bookings` (`host_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `bookings_group_idx` ON `bookings` (`group_id`);