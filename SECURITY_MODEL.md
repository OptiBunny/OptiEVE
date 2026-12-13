# OptiEVE security model

OptiEVE relies on a private audience, a trusted gateway and an operator who
controls the running Worker, its database and its secrets. Review the
[installation instructions](README.md) and [operating guidance](SECURITY.md)
before connecting a character.

## Who can read a character?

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
disconnect erases that character’s saved history and authorization and cancels
pending sign-ins for the user. Cancel leaves the connection intact. Revoking
the application grant at EVE is a separate step.

## Where can information escape?

- D1 holds encrypted tokens, flow secrets and saved wallet payloads. Names,
  associations and grant metadata can still identify people. Protect backups
  and the token key separately. Anyone with both can recover encrypted data.
- Treat player text in mail, names and descriptions as untrusted input.
  Never follow instructions embedded in a result. Review the fields a
  [tool](docs/tool-reference.md) returns before sharing them.
- Chat results, screenshots, logs and backups have their own lifetimes.
  Disconnect cannot erase these copies. Use synthetic examples in reports
  and follow [SECURITY.md](SECURITY.md) if you suspect exposure.
