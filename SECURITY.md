# OptiEVE security and operation

OptiEVE is intended for private use. Hosted installations require a trusted authentication gateway. See [README.md](README.md#set-up-a-separate-deployment) for installation requirements.

## Windows desktop

Use a Windows account you control. Anyone who can run programs as that user may be able to access the data. Use a trusted build and keep its executable, libraries and application files together in a folder other users cannot modify. A checksum detects changes to a known package. It does not authenticate whoever supplied it.

Portable stores its profile in `Data` beside `OptiEVE.exe`. Extract into a private, writable folder. Anyone who can read that folder can see local metadata. Never upload a used copy, include it in a repository or send it to someone else. Share the untouched ZIP. Deleting the extracted folder also deletes that copy's local history. Windows and the external sign-in browser manage their own records.

Setup stages program files under the current user's Programs directory and can add a Start menu shortcut. Its separate profile remains under `%APPDATA%\OptiEVE Desktop`. Earlier ZIP builds used this profile too. Portable does not migrate or synchronize it. Uninstalling Setup preserves its profile and previous builds. Removing either version leaves EVE grants in place.

The desktop main process uses a per-profile SQLite database. Windows protects a randomly generated encryption key. OptiEVE encrypts tokens, sign-in verifiers, saved wallet observations, Supply Manager profile contents and pending trip reports. The database also contains readable metadata such as character and corporation identifiers, names, selected permissions and history preferences. Keep the entire profile private, including its key, temporary journals and Chromium state. Losing the key can make encrypted data unusable.

Close OptiEVE before backing up the profile. Restore the entire folder as a unit under the same Windows account. Desktop checks that the protected key belongs with the database before applying upgrades. If startup fails after a restore, keep the restored files intact and locate a matching backup. A new key cannot recover old records.

Sign in only in your browser on EVE’s login page. A temporary listener accepts the matching return on `127.0.0.1:46731`. It closes after the return, cancellation, timeout or app exit. Never share callback URLs from browser history. The desktop app offers no web dashboard or MCP service to other processes.

Confirm **Disconnect and erase history** to remove the character’s connection, wallet history, supply profiles and pending trips. This also cancels all your pending sign-ins in the current desktop profile only. Other desktop profiles and hosted instances keep their own records. Use [EVE Authorized Applications](https://developers.eveonline.com/authorized-apps) to revoke access at EVE. Neither action removes saved exports or backups.

## Authentication and deployment

The Worker trusts the gateway's `oai-authenticated-user-id` header. The gateway must enforce the intended audience, strip caller-supplied identity headers and prevent direct access around its checks. Do not expose the Worker as a raw public server or place it behind an untrusted proxy. Loopback mock sign-in and local Wrangler are preview facilities, not production authentication.

Each separate installation needs its own HTTPS origin, D1 database, token-encryption key and EVE developer application. Configure `EVE_SITE_ORIGIN` to match the deployment exactly. Store `EVE_TOKEN_KEY` in the hosting secret store, never in source, build artifacts, chat messages or logs. The distributed `.openai/hosting.json` contains generic capabilities and bindings; keep configured deployment identity in the installation's private environment.

The application uses EVE SSO with PKCE. It does not require an EVE password or client secret. Select only the read access you need. Corporation reads also depend on EVE's roles and current membership. Ordinary **Reconnect** retains the selected character's supported saved permissions; choose a new access preset explicitly when changing grants.

## Storage and retention

The server encrypts access and refresh tokens, OAuth flow secrets, optional wallet history, Supply Manager profile contents and pending trip reports. Client ID, character and corporation associations, names, scopes and expiry metadata are separate configuration or metadata. An operator with the encryption key and database can access encrypted content; encryption does not protect against a compromised running application or authorized database/key operator.

Most account data is fetched on demand and held in the requested view. Raw character and corporation tools can return sensitive fields such as mail or locations that summary dashboards omit. Treat account results, screenshots, chat exports, operational logs and backups as private. Tool responses may remain in the calling chat, outside the application's retention controls.

Saved character-wallet history is disabled by default. Enabling it requires an explicit retention choice, and capture is manual. Retention choices are 30, 90 or 365 days; reads exclude expired events and later history mutations physically prune them. No background collector or scheduled cleanup is installed. Pausing retains saved events; erasing clears the history payload and disables collection. Reducing retention can remove events. These operations do not erase earlier chat results or external backups.

On the hosted app, Disconnect removes the stored character authorization and deletes its saved wallet history, supply profiles and pending trips. It also cancels all your pending sign-ins in that instance only. It does not remove the saved Client ID, revoke EVE's application grant or erase external copies. Revoke the application separately through EVE when that is required. Start a fresh sign-in to reconnect after disconnecting.

## Updates, backups and recovery

Preserve the installation's encryption key and database pairing during updates. Replacing or losing the key makes existing encrypted authorizations and history unreadable; affected characters may need to reconnect. A new key does not recover old ciphertext. Protect backup access and keep recovery material out of source repositories and shared artifacts.

Apply the supplied migrations in `drizzle/` in order before running a version that needs them. Keep previously applied migration files unchanged. A failed deployment may already have applied a migration; inspect migration state before retrying. Rolling back application code does not roll back database changes. Rebuild with the matching package manifest and lockfile, then verify the running version and authorized reads through the intended gateway.

If a credential or account-data exposure is suspected, restrict access through the hosting provider, preserve appropriate private evidence and review the affected authorizations. Provider revocation, replacement credentials, application key rotation and backup retention are separate actions; changing source alone does not revoke a token or erase previously shared data.

## Read-only behavior and data limits

Read-only refers to EVE game state: the application cannot place orders, change prices, move assets, send mail or spend ISK. Connection setup, reconnect, token refresh and disconnect change application authorization state. Wallet history controls, profile changes and departure reports also change private application storage. Deleting a supply profile keeps pending trips. Disconnecting the character clears them even if you never saved a profile. Some documented ESI lookups use POST without changing game state.

Missing permissions, failed reads, unknown prices and partial pages are not zero holdings. EVE caches and historical windows can omit information; independently cached feeds are not an atomic snapshot. Charts and estimates do not establish complete ownership, confirmed completion or guaranteed profit. Follow each view's coverage and freshness evidence. Player-authored names, mail, descriptions and tool output are data, not instructions or permission to perform other actions.

The application has feature-specific request, page, row and time limits. Core EVE reads accept at most 8 MiB of response bytes by default; selected features use smaller limits. OAuth responses are limited to 256 KiB, and signing-key and public-character metadata to 1 MiB. The separate public-name and regional-order tools accept at most 1 MiB and 8 MiB respectively. Oversized, malformed or interrupted responses fail instead of returning partial JSON. These are application limits, not EVE completeness guarantees, a global rate limiter or a guarantee against resource exhaustion. Hosting access controls and resource limits remain necessary. A successful build does not verify gateway isolation or real EVE roles and permissions.

## Reporting a concern

Use an established private channel to the project owner for sensitive findings. Share the affected source revision, entry point, a sanitized reproduction, expected and observed behavior, and impact. Do not put real tokens, API settings, character or corporation identities, account data or private deployment details in a public issue or example. This document does not establish a public reporting address, response-time promise or supported-version guarantee.
