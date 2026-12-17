CREATE TABLE `eve_supply_trips` (
	`user_id` text NOT NULL,
	`character_id` integer NOT NULL,
	`corporation_id` integer NOT NULL,
	`inventory` text NOT NULL,
	`revision` text NOT NULL,
	`encrypted` text,
	PRIMARY KEY(`user_id`, `character_id`, `corporation_id`, `inventory`),
	FOREIGN KEY (`user_id`,`character_id`) REFERENCES `eve_connections`(`user_id`,`character_id`) ON UPDATE no action ON DELETE cascade
);
