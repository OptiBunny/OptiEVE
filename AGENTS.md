# Working on OptiEVE

OptiEVE shows EVE Online data in a dashboard and through MCP tools. Keep game
access read-only. Use synthetic characters, inventories and prices when checking
a change. You can exercise the planner without a developer application or an
EVE account.

## Run a local check

1. Follow the [build prerequisites](README.md), including the Worker runtime
   prerequisite on Windows. Use the pinned pnpm version and run
   `pnpm install --frozen-lockfile`.
2. Run `pnpm dev` and open `/demo` on the local server. Choose **Assess job**
   with the shared stock example. **Additional cash** should show **220.00 ISK**.
   Switch to the missing evidence example and assess again. The same field
   should show **Unknown**. Check that the first result has cleared.
3. Run `pnpm build` after changing application code. Use `pnpm start` to check
   the built Worker locally. Keep preview servers on loopback.

## Trace a change

- For desktop changes, follow the [Windows build steps](README.md#build-the-windows-package).
  Check the same demo and workspace navigation in a fresh test profile.
  Keep the database and token key in the main process. Do not expose a
  general browser, file, command or network bridge to the dashboard.

- Start with `app/page.tsx` for the dashboard or `app/demo/page.tsx` for the
  sample planner. Follow the feature into `app/lib/` and check its callers in
  `app/api/eve/` and `app/mcp/route.ts`. Preserve the same units, time ranges
  and coverage information wherever a result appears.
- Exercise an empty result, a missing grant, an interrupted request and a
  character change during a read. A late response must never replace another
  character’s results. Keep unavailable amounts distinct from measured zero.
- Check the [dashboard guide](docs/dashboard-guide.md), [operations guide](docs/operations-guide.md)
  and [tool reference](docs/tool-reference.md) when labels, parameters or
  results change. Record what you ran and what still needs a hosted check.

## Protect the installation

Keep local configuration, database state, credentials and account output out of
patches and examples. Preserve existing migrations and third-party notices.
Read the [security model](SECURITY_MODEL.md) before changing authentication,
storage or tools. Use the [reporting guidance](SECURITY.md) for sensitive issues.
