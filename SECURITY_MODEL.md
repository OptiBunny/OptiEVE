# OptiEVE security model

Hosted OptiEVE relies on a private audience, a trusted gateway and an operator who
controls the running Worker, its database and its secrets. Review the
[installation instructions](README.md) and [operating guidance](SECURITY.md)
before connecting a character.

## Desktop trust boundary

The Windows app trusts the signed-in Windows user and the installed package.
The sandboxed dashboard loads bundled assets from an in-memory session. A
per-launch value gates calls to the shared read handlers. The main process
supplies the local profile identity, owns the SQLite database and uses Windows
key protection. Keep this identity out of hosted deployments.

The database stores a one-way check value derived from its random key.
Desktop compares it before upgrading a database so that restoring files
from two different profiles fails early. This check cannot protect against
software running as the same Windows user.

Only the sign-in callback listens on loopback. It verifies the expected host,
path and one-time state. The browser handles EVE login. The desktop app
does not expose the hosted ChatGPT tools. Review the [desktop precautions](SECURITY.md#windows-desktop)
before using real data.

### Windows package contents

Setup embeds the same portable archive and checks its SHA-256 before use.
It stages the program files separately, checks their contents and records
a local fingerprint. A changed file or unfamiliar layout stops replacement.
The fingerprint helps detect accidental changes. It cannot verify a publisher
or establish trust on a compromised PC. Check the download separately.

Setup manages only the current user's program files and an optional shortcut.
Setup uses the installed profile only at its program location with a valid
receipt. Removing it can leave an earlier build and the profile on disk.
Portable keeps its profile, session files and cache in Data beside the
executable. Use a private, writable directory and keep the whole profile
together. Never redistribute a used folder. Windows key protection can
prevent a profile from opening under another account or on another PC.
Each Portable folder has its own profile, separate from Setup. Disconnect
removes the selected character’s connection, saved wallet history, supply
profiles and pending trips. It also cancels your pending sign-ins in the
active profile only. Other copies and backups
keep their data. Neither disconnect nor removal revokes access at EVE.

## Who can read a hosted character?

The gateway must authenticate the caller, discard incoming identity headers
and supply its own `oai-authenticated-user-id`. Block routes that let a caller
reach the Worker directly. A forged identity at this boundary can expose
another user’s connections. Loopback preview uses mock identity and cannot
prove that a hosted gateway enforces these rules.

The gateway identifies the user. EVE sign-in with PKCE authorizes a character
for specific scopes. Keep the application, selected permissions and character
bound to the sign-in flow. A corporation read can still fail when a role or
membership changes. Never substitute a different character on failure.

## What can change?

EVE game access is read-only. Some lookups use POST. OptiEVE can still save
connection settings, refresh tokens and change its own database. Check the
configured HTTPS origin for browser actions and keep identities separate in
responses, caches and stored records.

Saved wallet history starts disabled. Users choose a retention period and
capture events manually. Reads omit expired events before a later history
change removes them from storage. Pausing keeps existing records. Confirming
disconnect erases that character’s authorization, wallet history, supply
profiles and pending trips. It cancels the user’s pending sign-ins in this
hosted instance only. Other profiles and
instances are unaffected. Cancel leaves the connection intact. Revoking
the application grant at EVE is a separate step.

## Where can information escape?

- Supply Manager stores pending trips separately from saved preferences.
  An open report can include a cargo manifest. Deleting a profile leaves
  trips on hold until the user clears them or disconnects the character.
- The app encrypts tokens, flow secrets, saved wallet payloads, supply profile
  contents and trip reports before storing them in D1. Character names,
  associations and grant metadata can still identify people. Protect backups
  and the token key separately. Anyone with both can recover encrypted data.
- Treat player text in mail, names and descriptions as untrusted input.
  Never follow instructions embedded in a result. Review the fields a
  [tool](docs/tool-reference.md) returns before sharing them.
- Chat results, screenshots, logs and backups have their own lifetimes.
  Disconnect cannot erase these copies. Use synthetic examples in reports
  and follow [SECURITY.md](SECURITY.md) if you suspect exposure.
