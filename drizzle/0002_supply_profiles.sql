CREATE TABLE `eve_supply_profiles` (
	`user_id` text NOT NULL,
	`character_id` integer NOT NULL,
	`profile_id` text NOT NULL,
	`revision` text NOT NULL,
	`encrypted` text NOT NULL,
	PRIMARY KEY(`user_id`, `character_id`, `profile_id`),
	FOREIGN KEY (`user_id`,`character_id`) REFERENCES `eve_connections`(`user_id`,`character_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `eve_supply_selection` (
	`user_id` text PRIMARY KEY NOT NULL,
	`character_id` integer NOT NULL,
	`profile_id` text NOT NULL,
	FOREIGN KEY (`user_id`,`character_id`,`profile_id`) REFERENCES `eve_supply_profiles`(`user_id`,`character_id`,`profile_id`) ON UPDATE no action ON DELETE cascade
);
