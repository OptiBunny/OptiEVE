import { sqliteTable, text, integer, primaryKey, foreignKey } from "drizzle-orm/sqlite-core";
export const eveSettings=sqliteTable("eve_settings",{userId:text("user_id").primaryKey(),clientId:text("client_id").notNull()});
export const eveOauthStates=sqliteTable("eve_oauth_states",{stateHash:text("state_hash").primaryKey(),userId:text("user_id").notNull(),encrypted:text("encrypted").notNull(),expires:integer("expires").notNull()});
export const eveConnections=sqliteTable("eve_connections",{
 userId:text("user_id").notNull(),characterId:integer("character_id").notNull(),name:text("name").notNull(),corporationId:integer("corporation_id").notNull(),scopes:text("scopes").notNull(),encrypted:text("encrypted").notNull(),expires:integer("expires").notNull(),refreshLock:text("refresh_lock"),refreshUntil:integer("refresh_until"),historyEpoch:text("history_epoch").notNull().default("")
},table=>[primaryKey({columns:[table.userId,table.characterId]})]);
export const eveWalletHistory=sqliteTable("eve_wallet_history",{
 userId:text("user_id").notNull(),characterId:integer("character_id").notNull(),generation:text("generation").notNull(),enabled:integer("enabled").notNull(),retentionDays:integer("retention_days").notNull(),encrypted:text("encrypted").notNull()
},table=>[primaryKey({columns:[table.userId,table.characterId]}),foreignKey({columns:[table.userId,table.characterId],foreignColumns:[eveConnections.userId,eveConnections.characterId]}).onDelete("cascade")]);
// Saved Supply Manager preferences contain no live evidence. Removing a
// connection also clears its profiles and any corresponding selection.
export const eveSupplyProfiles = sqliteTable('eve_supply_profiles', {
 userId: text('user_id').notNull(), characterId: integer('character_id').notNull(),
 profileId: text('profile_id').notNull(), revision: text('revision').notNull(),
 encrypted: text('encrypted').notNull(),
}, table => [
 primaryKey({ columns: [table.userId, table.characterId, table.profileId] }),
 foreignKey({ columns: [table.userId, table.characterId], foreignColumns: [eveConnections.userId, eveConnections.characterId] }).onDelete('cascade'),
]);
export const eveSupplySelection = sqliteTable('eve_supply_selection', {
 userId: text('user_id').primaryKey(), characterId: integer('character_id').notNull(),
 profileId: text('profile_id').notNull(),
}, table => [
 foreignKey({ columns: [table.userId, table.characterId, table.profileId], foreignColumns: [eveSupplyProfiles.userId, eveSupplyProfiles.characterId, eveSupplyProfiles.profileId] }).onDelete('cascade'),
]);
export const eveSupplyTrips = sqliteTable('eve_supply_trips', {
 userId: text('user_id').notNull(), characterId: integer('character_id').notNull(),
 corporationId: integer('corporation_id').notNull(), inventory: text('inventory').notNull(),
 revision: text('revision').notNull(), encrypted: text('encrypted'),
}, table => [
 primaryKey({ columns: [table.userId, table.characterId, table.corporationId, table.inventory] }),
 foreignKey({ columns: [table.userId, table.characterId], foreignColumns: [eveConnections.userId, eveConnections.characterId] }).onDelete('cascade'),
]);
