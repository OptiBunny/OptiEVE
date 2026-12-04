# MCP tool reference

OptiEVE exposes these tools through `/mcp`. EVE account connections use the authorization code flow with PKCE. Corporation reads require the appropriate scopes and character roles. `wallet_history_status` and `wallet_history_report` read saved wallet history. The configure, capture and clear tools manage the records held by OptiEVE. The application cannot place orders, change prices, move assets or spend ISK.

[Connections and data access](#connections-and-data-access) · [Character reports](#character-reports) · [Markets and operations](#markets-and-operations) · [Manufacturing](#manufacturing) · [Saved wallet history](#saved-wallet-history)

## Connections and data access

| Tool | Data returned |
| --- | --- |
| `connection_status` | Connected characters, granted scopes and setup URLs |
| `character_overview` | The personal dashboard’s six summaries, with per-section permissions, coverage and freshness |
| `read_character_data` | An allowlisted character dataset, with dataset-specific parameters and pagination |
| `read_corporation_data` | Wallet balances, assets and name/location lookups, order history, contracts and items/bids, industry jobs, blueprints, facilities, structures, mining extractions, freelance jobs, projects and your selected character’s contribution |
| `read_private_data` | One page of orders, assets, wallet transactions or wallet journal |
| `resolve_names` | Public EVE names for supplied IDs |

## Character reports

| Tool | Data returned |
| --- | --- |
| `character_training_report` | Compact skill, attribute and planned-training briefing with upcoming finishes and omitted-row counts |
| `character_clone_report` | Separate active-implant and stored-clone evidence, full received counts and bounded previews without clone names or locations |
| `character_notifications_report` | Aggregate notification read/unread, date and type counts, omitting text, senders and message identities |
| `character_contacts_report` | One page of contacts counted by type, positive/neutral/negative standing, blocked status and watched setting. Up to 20 unnamed label groups can overlap. Contact identities and private label names are omitted. |
| `character_mail_report` | Separate mailbox unread counters and bounded header read/date/label counts, without subjects, private label names or correspondents |
| `character_fittings_report` | Saved-plan and item-presence counts with bounded public type groups, omitting private fitting names and identities |
| `character_freelance_report` | One character’s returned freelance participation list, bounded job previews and optional explicitly selected own participation |
| `character_calendar_report` | One calendar-summary batch with response and date-window counts, a bounded UTC schedule and explicit continuation evidence |

## Markets and operations

| Tool | Data returned |
| --- | --- |
| `public_market` | One page of public regional orders for an item |
| `wallet_activity_report` | One journal page’s cash-flow totals and categories, with the latest thirty returned UTC dates and explicit omissions |
| `historical_orders_report` | One page of personal historical orders, with state and side counts, leading item types, UTC issue dates and explicit omissions |
| `open_orders_report` | Separate remaining bid/asking values, full-response expiry evidence and bounded type/order previews |
| `contracts_report` | One contracts-page briefing with status/type counts and up to twenty upcoming offer expirations |
| `market_transactions_report` | Compact gross purchase/sale activity for one owned transaction batch, with bounded date/type groups and explicit cursor coverage |
| `inventory_reference_report` | One asset-page reference subtotal using public average prices, with pricing coverage, up to twenty types/categories and explicit omissions |
| `industry_jobs_report` | Reported job states, active-job schedule and compact upcoming/attention lists for one owned jobs response |
| `planetary_colony_report` | One explicitly selected colony’s reported extractor schedule, independent source freshness and up to twenty extractor-detail rows |

## Manufacturing

| Tool | Data returned |
| --- | --- |
| `manufacturing_item_search` | Bounded public item search with recipe IDs and official catalog provenance |
| `manufacturing_recipe` | Official manufacturing inputs, output units, required skills and base time |
| `manufacturing_catalog_status` | Latest official SDE manifest compared with the pinned catalog |
| `manufacturing_requirements` | Deterministic material quantities from runs, ME and an explicit facility multiplier |
| `manufacturing_market_history` | Public regional history with cache evidence; not station liquidity |
| `manufacturing_industry_costs` | Manufacturing system index and requested input adjusted prices |
| `manufacturing_station_quote` | Exact NPC-station depth, minimum fills, owned-order exclusions and expiry |
| `assess_manufacturing` | Owner-scoped stock, blueprint, skills, funding, market depth and conditional economics |
| `manufacturing_compare` | Up to five alternatives under one context and completion-time freshness check |
| `manufacturing_plan` | Combined production and shopping plan with shared stock, wallet, copy runs and depth |

## Saved wallet history

| Tool | Data returned |
| --- | --- |
| `wallet_history_status` | Private character-wallet history settings and saved coverage |
| `wallet_history_report` | Saved cash-flow totals, daily series and categories |
| `configure_wallet_history` | Explicit opt-in, pause and retention settings in the private app |
| `capture_wallet_history` | Explicit manual capture into already enabled private history |
| `clear_wallet_history` | Explicit erasure of saved financial history and disablement |

[Connect a character](../README.md#connect-a-character) · [Dashboard guide](dashboard-guide.md) · [Operations overviews](operations-guide.md)
