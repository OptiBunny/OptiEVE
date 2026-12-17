# OptiEVE

OptiEVE is a read-only dashboard for EVE Online character and corporation data. The Windows preview and hosted app share the same workspaces, charts, calculations and access checks. The hosted app also provides MCP tools for ChatGPT.

[**Windows desktop**](#windows-desktop-preview) · [**Preview the web app**](#build-and-run) · [**Connect a character**](#connect-a-character) · [**Connect to ChatGPT**](docs/hosted-setup.md) · [**Tool reference**](docs/tool-reference.md)

## Choose a package

| If you want to… | Use this file | What it does |
|---|---|---|
| Open OptiEVE from the Windows Start menu | `OptiEVE-Desktop-Setup.exe` | Installs the dashboard for the current Windows user. |
| Run the same dashboard from an extracted folder | `OptiEVE-Desktop-Portable.zip` | Runs without installation and keeps its profile in `Data` beside the executable. |
| Connect a private dashboard to your own ChatGPT | `OptiEVE-Hosted.zip` | Extract the ZIP and open **START-HERE.html**. The [text guide](docs/hosted-setup.md) covers the same four steps. |
| Inspect the code or build your own copy | `OptiEVE-Source.zip` | Includes the desktop and web source, migrations, dependency lock and [build instructions](#build-and-run). |

Hosted includes the exact Source download and its checksum. Use that inner ZIP for setup. The Windows installer contains the same program as Portable. Both use the same dashboard code as Hosted. Only Hosted connects these tools to ChatGPT. Each installation keeps its own data.

These are preview builds. Check the SHA-256 of your download against the checksum from a trusted source. For example, in PowerShell, run `Get-FileHash -Algorithm SHA256 .\OptiEVE-Desktop-Setup.exe` in the download folder. Compare the entire hash with the first value in the matching `.sha256` file. Stop if they differ.

## Windows desktop preview

Portable, Setup and the hosted app keep separate connections and history. Portable starts with a new profile even if you have used Setup or an older ZIP. It leaves the old Windows profile alone.

### Run without installing

1. Extract the **whole Portable ZIP** into a new, private, writable folder on a local drive. Open **OptiEVE.exe** from that folder.
2. On first launch OptiEVE creates **Data** beside the executable. It holds settings, saved connections, history, the protected key and browser state. Keep it private. Share only the original ZIP.
3. To move the app, close it and move the entire folder, including **Data**, on the same PC under the same Windows account. Launch from the new location. Windows protects saved sign-ins, so for a different PC or account use a clean extraction and sign in again.

If the folder is read-only or contains an unrelated Data folder, use a fresh extraction. Portable never imports an installed profile. Windows and your external sign-in browser may keep their own records outside the folder.

### Run the Windows package

1. Use a trusted build on x64 Windows. This preview is unsigned. Setup uses the Windows .NET Framework. Neither Windows package needs Node or a local Worker.
2. With **Setup**, open the installer, choose whether to add a Start menu shortcut, select **Install**, then **Open OptiEVE**. Keep this installer for removal. With **Portable**, extract the **whole ZIP** to a new folder before opening **OptiEVE.exe**. Try **Explore the synthetic manufacturing demo** offline.
3. For real data, open **Setup → Connections**. Register a separate application at [EVE Developer Applications](https://developers.eveonline.com/applications). Enter the website and read scopes shown under **Application details & read scopes**. Use **`http://127.0.0.1:46731/eve/callback`** exactly as the callback. Keep your hosted registration unchanged.
4. Paste the public **Client ID**, review the selected access, then choose **Continue to EVE sign-in**. Complete sign-in in your default browser. Return to the app to check the result. If you change your mind, choose **Cancel sign-in** before authorizing. If another program occupies port 46731, close that program if appropriate and try again.
5. In **Character → Overview**, select the character and choose **Load overview**. Live reads require internet access. Optional wallet history uses manual captures. ChatGPT has no connection to the desktop database.

Use **Ctrl + Plus** or **Ctrl + Minus** to zoom between 50% and 200%. **Ctrl + 0** restores 100%. The top-row **Ctrl + =** shortcut also zooms in.

### Update or remove the app

Close OptiEVE and back up the entire profile before updating. Portable keeps it in `Data` next to `OptiEVE.exe`. Setup and earlier ZIP builds use `%APPDATA%\OptiEVE Desktop`. Removing program files does not revoke EVE permissions. Review [local storage and sign-in](SECURITY.md#windows-desktop) before moving or removing data.

- **Setup** installs to `%LOCALAPPDATA%\Programs\OptiEVE Desktop`. Open the next installer and choose **Update**. Setup checks the existing files, saves the previous build in a sibling folder named `OptiEVE.previous.…` and shows its name. Repeating the same build checks the files without making another copy. To uninstall, run the matching installer and choose **Remove app**, then confirm.
- **Portable** updates go in a new, empty folder on the same PC and Windows account. If the old copy already has a `Data` folder, copy that entire folder beside the new `OptiEVE.exe` before first launch. Verify the new build before discarding the old one. Each copy keeps its own history. Disconnecting in one leaves the other intact.
- **Earlier ZIP builds** used the Windows profile. If the old build has no `Data` folder, start fresh and sign in again. Leave the old Windows profile in place. Setup may still use it.

Some NVIDIA drivers create an empty `NVIDIA Corporation\umdlogs` folder inside the installed app when it opens. Setup accepts this exact empty pair of folders and removes them when you uninstall. If an earlier installer stopped after you opened the app, close OptiEVE and use the corrected Setup for the same app build.

If Setup stops, close any running copy, check free space and verify your download. Setup preserves unfamiliar files, including driver logs, and refuses other changes to the folder layout. Use a fresh portable folder if needed. A saved program folder alone cannot restore your data.

### Build the Windows package

Use a clean source directory on Windows x64, Node.js 24.22.3, pnpm 11.25.0 and 64-bit PowerShell 7.4 or newer. Download [Electron 45.6.1 for Windows x64](https://github.com/electron/electron/releases/download/v45.6.1/electron-v45.6.1-win32-x64.zip) into Downloads. The packaging script verifies the pinned SHA-256 before building. Run these commands from the source root, using a new output directory outside it.

```powershell
pnpm install --frozen-lockfile
$runtime = Join-Path $HOME 'Downloads\electron-v45.6.1-win32-x64.zip'
$output = Join-Path $HOME 'Downloads\OptiEVE-preview'
./desktop/package.ps1 -RuntimeArchive $runtime -OutputDirectory $output -WithSetup
```

The output includes the portable ZIP, Setup with that exact ZIP embedded, and a checksum file for each. Omitting `-WithSetup` builds the original ZIP-only output named `OptiEVE-windows-x64.zip`. Keep the runtime and application notices with the package. Updates are manual.

## Build and run

On x64 Windows, the local Cloudflare Worker also requires the Microsoft Visual C++ v14 x64 runtime. If the build succeeds but local Wrangler startup or a local D1 command reports `write EOF`, check whether that runtime is installed. A missing runtime DLL can cause Windows to stop `workerd.exe` with code `0xC0000135`. Install or repair the x64 redistributable, then retry the command. [Microsoft Visual C++ Redistributable downloads](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist)

### Preview the dashboard

From the project directory, use Node.js **24.22.3** and **pnpm 11.25.0**. The project accepts Node 22.x starting at 22.13.0, or Node 24 and later. A pinned lint dependency excludes Node 23. Install the locked dependencies, including build dependencies, and start the development server.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local URL printed in the terminal, usually `http://localhost:5173`. Choose **Explore the synthetic manufacturing demo** or open `/demo` directly. The demo needs no sign-in, database or API settings.

Choose **Try mock sign-in** to explore the dashboard with an empty local profile. Browse the workspaces, open **Manufacturing** to try sample jobs, then choose **Sign out of preview**. This loopback preview does not use a ChatGPT account or connect to EVE. For real character data, use the [Windows app](#windows-desktop-preview) or a [private hosted deployment](#set-up-a-separate-deployment).

In the demo, leave **Example evidence** on **Complete evidence · shared stock** and choose **Assess job**. Under **Job assessment**, **Additional cash** shows **220.00 ISK**. Switch to **Missing evidence · unknown values** and choose **Assess job** again. The same field now shows **Unknown** because the planner lacks the evidence to price the shortfall.

### Build and run the Worker locally

```sh
pnpm build
pnpm start
```

The app runs on Vinext/React and Cloudflare Workers with D1 storage and Sites hosting. The build writes `dist/server/wrangler.json`. The start command runs the built Worker locally with Wrangler on loopback. You can open `/demo` there. The built Worker expects a hosting gateway for sign-in. Use `pnpm dev` for the local mock. Publishing, applying hosted migrations, and configuring the authentication gateway are separate steps in [hosted setup](#set-up-a-separate-deployment).

The optional connected-app preview bridge requires HTTP and a fixed port. It supports IPv4/IPv6 loopback and wildcard listeners while keeping bridge requests on loopback. HTTPS and remote-only listener settings fail explicitly. Hosted connections use a separate runtime binding.

For managed Linux/Sites installations, use `install:ci`. It requires the managed environment’s shell utilities and selects a writable package store on each run. For dependency repairs there, rerun `install:ci`. A later bare pnpm command uses the workspace and environment defaults. Keep the dependency versions, lockfile and build configuration together. Keep installed dependencies, environment files, authorization databases, logs and generated runtime state out of distributions.

## Set up a separate deployment

For a guided setup, [follow the ChatGPT walkthrough](docs/hosted-setup.md). The Hosted download includes an offline helper that formats your callback and provides copyable setup and test requests. You need ChatGPT Sites access, permission to create a plugin and your own EVE application. Your Site stays under your account. No existing OptiEVE account or shared service is required.

### Hosting checklist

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

After the Site owner publishes privately with MCP enabled, review the plugin card in ChatGPT. Install or connect the Site’s own plugin if prompted. Start a fresh private chat in the same workspace. For help, see [Check the ChatGPT connection](docs/hosted-setup.md#4-check-the-chatgpt-connection).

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
| Operations | [Supply Manager](docs/dashboard-guide.md#supply-manager) · <a name="operations-overviews"></a>[Orders, blueprints, inventory, training and corporation operations](docs/operations-guide.md) |

## Authentication and data handling

Hosted routes trust the `oai-authenticated-user-id` header supplied by the Sites gateway. **Do not expose the worker as a raw public server or put it behind an untrusted proxy.** The authentication gateway must prevent callers from forging trusted identity headers and enforce the deployment's audience. Local mock sign-in does not provide these guarantees.

The host or the desktop main process encrypts tokens, PKCE verifiers, saved wallet observations, Supply Manager profile contents and pending trip reports. Connection metadata, including character names and IDs, is stored separately. Treat account data, chat exports and database backups as private.

Choose **Disconnect** to review the selected character. **Cancel** keeps the connection and saved data. **Disconnect and erase history** removes the character’s stored authorization, permanently deletes their saved wallet history, supply profiles and pending trips, and cancels all your pending sign-ins in the current desktop profile or hosted instance only. This includes trips reported without saving a profile. Other copies and backups keep their records. An earlier callback cannot restore the removed connection here. Reconnecting starts a fresh sign-in and does not restore deleted data. Revoking the application grant at EVE is a separate action. See [SECURITY.md](SECURITY.md) for deployment and disclosure guidance.

## Data limits

EVE caches API responses and limits historical availability. Follow pagination and wallet transaction cursors before computing totals. Transaction cursors include their boundary record: deduplicate transaction IDs when combining manually requested batches, and request the next batch only when `nextFromId` is non-null. An unchanged or forward-only batch now returns a null continuation. This means no further backward cursor was established, not that complete history was returned. See [CCP’s inclusive cursor documentation](https://developers.eveonline.com/docs/services/esi/pagination/from-id/). Corporation wallet transaction and journal reads cover one selected division at a time; balance reads report the returned divisions with explicit coverage. Public regional market books can omit private structure orders. After you load a view, OptiEVE [refreshes it at EVE’s cache expiry](docs/dashboard-guide.md#refresh-while-the-app-is-open) while it remains open. Closing the window stops updates. The app does not maintain a long-term transaction archive.

## Third-party notices

Preserve the bundled notices in `vendor/shadcn-tailwind-4.13.0.LICENSE.md` and `scripts/vite/sites-vite-plugin.LICENSE`, along with dependency licenses. This README does not add or change a license grant for the project.
