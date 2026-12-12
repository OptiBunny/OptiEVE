# OptiEVE

OptiEVE is a private, read-only dashboard and MCP connector for EVE Online character and corporation data.

[**Preview locally**](#build-and-run) · [**Connect a character**](#connect-a-character) · [**Set up a private deployment**](#set-up-a-separate-deployment) · [**Tool reference**](docs/tool-reference.md)

## Build and run

On x64 Windows, the local Cloudflare Worker also requires the Microsoft Visual C++ v14 x64 runtime. If the build succeeds but local Wrangler startup or a local D1 command reports `write EOF`, check whether that runtime is installed. A missing runtime DLL can cause Windows to stop `workerd.exe` with code `0xC0000135`. Install or repair the x64 redistributable, then retry the command. [Microsoft Visual C++ Redistributable downloads](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist)

### Preview the dashboard

From the project directory, use Node.js **22.13.0 or newer** and **pnpm 11.25.0**. Install the locked dependencies, including build dependencies, and start the development server.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local URL printed in the terminal, usually `http://localhost:5173`. On the home page, choose **Explore the synthetic manufacturing demo**, or open `/demo` at the same address. You can try the manufacturing planner with sample data before connecting an EVE character. The local preview uses mock sign-in on loopback. For real character data, use a [private hosted deployment](#set-up-a-separate-deployment).

In the demo, leave **Example evidence** on **Complete evidence · shared stock** and choose **Assess job**. Under **Job assessment**, **Additional cash** shows **220.00 ISK**. Switch to **Missing evidence · unknown values** and choose **Assess job** again. The same field now shows **Unknown** because the planner lacks the evidence to price the shortfall.

### Build and run the Worker locally

```sh
pnpm build
pnpm start
```

The app runs on Vinext/React and Cloudflare Workers with D1 storage and Sites hosting. The build writes `dist/server/wrangler.json`. The start command runs the built Worker locally with Wrangler on loopback. Publishing, applying hosted migrations, and configuring the authentication gateway are separate steps in [hosted setup](#set-up-a-separate-deployment).

The optional connected-app preview bridge requires HTTP and a fixed port. It supports IPv4/IPv6 loopback and wildcard listeners while keeping bridge requests on loopback. HTTPS and remote-only listener settings fail explicitly. Hosted connections use a separate runtime binding.

For managed Linux/Sites installations, use `install:ci`. It requires the managed environment’s shell utilities and selects a writable package store on each run. For dependency repairs there, rerun `install:ci`. A later bare pnpm command uses the workspace and environment defaults. Keep the dependency versions, lockfile and build configuration together. Keep installed dependencies, environment files, authorization databases, logs and generated runtime state out of distributions.

## Set up a separate deployment

Use these steps to create a private hosted installation for real EVE data. If your deployment is already running and configured, go to [Connect a character](#connect-a-character).

1. Associate the checkout with your own new Sites project through the supported Sites workflow. Ensure `.openai/hosting.json` uses the new project's identity, the `mcp` capability and D1 binding `DB`.
2. Provision a separate D1 database and apply the migrations in `drizzle/` through that workflow.
3. Set `EVE_SITE_ORIGIN` to the exact HTTPS origin of your deployment.
4. Generate a fresh cryptographically random 32-byte key, encode it in standard base64, and store it as the hosted secret `EVE_TOKEN_KEY`. Keep it out of source, build artifacts and logs. Do not reuse another deployment's key or authorization database.
5. Publish using the supported Sites source and build workflow, retaining the private audience and authentication gateway.
6. Register your own EVE developer application. Use the deployment origin as its website and `${EVE_SITE_ORIGIN}/eve/callback` as its callback URL. Add the read scopes shown by the setup page.
7. In the private dashboard, open **Setup → Connections** and enter the application's public **Client ID**. Then [connect a character](#connect-a-character).

Keep an existing installation’s encryption key unless you intend to rotate it. Replacing the key makes saved authorizations unreadable and requires affected characters to reconnect.

### Connect a character

1. Open **Setup → Connections** on your private deployment.
2. Under **Add a character or change access**, use **Character only** for personal data. If you need corporation data, review the additional permissions and check that the developer application has the selected scopes.
3. Choose **Continue to EVE sign-in** and authorize the character on EVE’s sign-in page. OptiEVE uses the public Client ID and does not collect your EVE password or store a client secret.
4. Open **Character → Overview**, select your character and choose **Load overview**. The status line shows **Overview as of** followed by the report time. Each card shows its results or explains why a read is unavailable. If a card needs a permission, choose **Review access**. Under **Add a character or change access**, select every read permission you want to keep, including the missing one. Choose **Continue to EVE sign-in** and authorize the same character again. **Reconnect** requests the existing supported permissions.

To check the connection in ChatGPT, ask the OptiEVE plugin “Which characters are connected, and what access has each granted?” The `connection_status` tool returns that list.

## Tool reference

[Browse all 38 MCP tools](docs/tool-reference.md) for character and corporation data, markets, manufacturing and saved wallet history.

## Workspace navigation

[Open the dashboard guide](docs/dashboard-guide.md#workspace-navigation) for the workspace layout, or jump to a topic below.

| Topic | Guide |
| --- | --- |
| Character | <a name="notifications"></a>[Notifications](docs/dashboard-guide.md#notifications) · <a name="contacts"></a>[Contacts](docs/dashboard-guide.md#contacts) · <a name="mail-activity"></a>[Mail](docs/dashboard-guide.md#mail-activity) · <a name="saved-fittings"></a>[Fittings](docs/dashboard-guide.md#saved-fittings) · <a name="clones-and-implants"></a>[Clones and implants](docs/dashboard-guide.md#clones-and-implants) · <a name="calendar-summaries"></a>[Calendar](docs/dashboard-guide.md#calendar-summaries) · <a name="reputation-and-loyalty"></a>[Reputation and loyalty](docs/dashboard-guide.md#reputation-and-loyalty) |
| Finance | <a name="personal-historical-orders"></a>[Historical orders](docs/dashboard-guide.md#personal-historical-orders) · <a name="regional-market-history"></a>[Regional prices](docs/dashboard-guide.md#regional-market-history) · <a name="saved-wallet-history-and-reports"></a>[Saved wallet history](docs/dashboard-guide.md#saved-wallet-history-and-reports) |
| Industry and jobs | <a name="manufacturing-planning-in-chat"></a>[Manufacturing in chat](docs/dashboard-guide.md#manufacturing-planning-in-chat) · <a name="personal-industry"></a>[Personal industry](docs/dashboard-guide.md#personal-industry) · <a name="personal-freelance-participation"></a>[Freelance jobs](docs/dashboard-guide.md#personal-freelance-participation) |
| Operations | <a name="operations-overviews"></a>[Orders, blueprints, inventory, training and corporation operations](docs/operations-guide.md) |

## Authentication and data handling

Production routes trust the `oai-authenticated-user-id` header supplied by the Sites gateway. **Do not expose the worker as a raw public server or put it behind an untrusted proxy.** The authentication gateway must prevent callers from forging trusted identity headers and enforce the deployment's audience. Local mock sign-in does not provide these guarantees.

Tokens and PKCE verifiers are encrypted on the server. Connection metadata, including character names and IDs, is stored separately. Authorized read results are returned to the calling client; treat account data, chat exports and database backups as private.

Choose **Disconnect** to review the selected character. **Cancel** keeps the connection and saved history. **Disconnect and erase history** removes the character’s stored authorization, permanently deletes their saved wallet history from OptiEVE and cancels your pending sign-ins. An earlier callback cannot restore the removed connection. Reconnecting starts a fresh sign-in and does not restore deleted history. Revoking the application grant at EVE is a separate action. See [SECURITY.md](SECURITY.md) for deployment and disclosure guidance.

## Data limits

EVE caches API responses and limits historical availability. Follow pagination and wallet transaction cursors before computing totals. Transaction cursors include their boundary record: deduplicate transaction IDs when combining manually requested batches, and request the next batch only when `nextFromId` is non-null. An unchanged or forward-only batch now returns a null continuation. This means no further backward cursor was established, not that complete history was returned. See [CCP’s inclusive cursor documentation](https://developers.eveonline.com/docs/services/esi/pagination/from-id/). Corporation wallet transaction and journal reads cover one selected division at a time; balance reads report the returned divisions with explicit coverage. Public regional market books can omit private structure orders. The application does not provide a long-term transaction archive or recurring polling.

## Third-party notices

Preserve the bundled notices in `vendor/shadcn-tailwind-4.13.0.LICENSE.md` and `scripts/vite/sites-vite-plugin.LICENSE`, along with dependency licenses. This README does not add or change a license grant for the project.
