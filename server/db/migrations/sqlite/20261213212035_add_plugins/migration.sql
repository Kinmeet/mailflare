CREATE TABLE `plugin_records` (
	`id` text PRIMARY KEY,
	`plugin_id` text NOT NULL,
	`collection` text NOT NULL,
	`record_id` text NOT NULL,
	`data` text NOT NULL,
	`index_key` text,
	`sort_value` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `plugin_states` (
	`plugin_id` text PRIMARY KEY,
	`enabled` integer DEFAULT true NOT NULL,
	`installed_version` text,
	`choice` text,
	`choice_by` text,
	`choice_surface` text,
	`choice_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `plugin_records_key_idx` ON `plugin_records` (`plugin_id`,`collection`,`index_key`,`sort_value`);--> statement-breakpoint
CREATE INDEX `plugin_records_sort_idx` ON `plugin_records` (`plugin_id`,`collection`,`sort_value`);