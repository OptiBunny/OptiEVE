# Connect OptiEVE to your own ChatGPT

Use this guide if you prefer text or your browser blocks the offline wizard. The Hosted ZIP includes both versions of this guide and the complete Source ZIP. Nothing needs to be installed on Windows to use the hosted app.

**Already connected?** Keep the same Site and use the update instructions at the end. The creation request is for first setup only.

## 1. Create a private Site

You need an EVE account and a ChatGPT account with [Sites access](https://help.openai.com/en/articles/20001339-creating-and-using-chatgpt-sites) and [permission to create a plugin](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites). Check both in the workspace you intend to use. Account limits and administrator policies apply. Workspace administrators may have access even when the audience is private.

1. If you downloaded **OptiEVE-Hosted.zip**, extract it and find **OptiEVE-Source.zip** beside **START-HERE.html**. If you downloaded Source directly, keep your original ZIP for the next step. For guided setup, open **START-HERE.html** in Hosted or **docs/hosted-setup.html** in Source.
2. Open [ChatGPT](https://chatgpt.com/) and start a new chat with **@Sites**. Attach only **OptiEVE-Source.zip**. The identical standalone Source download also works. Never upload an existing Site export, Windows Data folder, saved settings or a database.
3. Copy the following request into that chat. If ZIP attachments are unavailable, extract the Source ZIP into a new folder. Open the folder in Codex with Sites access and replace “the attached OptiEVE-Source.zip” with “the open source folder” in the request.

```text
@Sites Create a NEW private OptiEVE Site for my account from the attached OptiEVE-Source.zip. Use the existing Vinext project at its root, including .openai/hosting.json and the lockfile. Do not reuse or update another Site. If the files, Sites or plugin permissions are unavailable, stop and tell me what is missing.

Keep access private with the Sites sign-in gateway. Retain the mcp capability and /mcp. Provision a new D1 database bound as DB and apply the migrations in drizzle/ in order. Set EVE_SITE_ORIGIN to the new Site’s exact HTTPS origin. Generate 32 cryptographically random bytes in the deployment environment, encode as standard base64 and save once as the runtime secret EVE_TOKEN_KEY. Never show the value or put it in code, logs, files or chat. If a secure step is unavailable, stop and explain it. Preserve the same Site, database and key if we resume.

Build with the supplied scripts. Use synthetic data for preview. Before publishing, show me the private audience, the Site address and the tool permissions for approval. Publish privately only after I approve. Verify sign-in protection, the dashboard and the Site’s plugin. Show its install card, my Site URL and the exact /eve/callback URL. I will register my own EVE application and authorize my characters myself.
```

Review the audience before approving publication. The dashboard should require ChatGPT sign-in. Stop if your deployment exposes account data while signed out or asks you to put a key into a chat. Publishing to a private audience creates the Site plugin. Keep the card for step 4.

## 2. Check both addresses

Open your Site from ChatGPT and go to **Setup → Connections**. Compare the website shown under **Application details & read scopes** and the **Callback URL** with your Site. For example, a Site at `https://example.chatgpt.site` uses `https://example.chatgpt.site/eve/callback`. Replace the entire example hostname with your own. Never paste an address from a sign-in redirect.

The offline wizard formats default ChatGPT Sites addresses. If you have configured a custom domain, use the exact HTTPS origin configured for this installation. The website, dashboard and callback must agree. If they differ, correct `EVE_SITE_ORIGIN` on this Site before authorizing a character.

## 3. Connect one EVE character

1. On **Setup → Connections**, choose **Character only** to begin. Add optional corporation reads only if needed. Review **Application details & read scopes**. Character reads can include mail, location and finances. Corporation data also requires the appropriate roles.
2. Open [EVE Developer Applications](https://developers.eveonline.com/applications). Register your own OptiEVE application. If asked, choose **Authentication & API Access**. Use the website and callback from step 2. Add the read scopes shown for your selection.
3. Paste only the public **Client ID** into your private dashboard. Select **Continue to EVE sign-in**. Check the character and permissions on EVE’s website. Never send anyone a client secret, password, sign-in link, key or token.
4. Back on the Site, select **Character → Overview** and **Load overview**. Confirm that your character appears.

## 4. Check the ChatGPT connection

In the same ChatGPT account and workspace, review the Site plugin card. Choose **Install** or **Connect** if offered. If the card is missing, look under **Plugins → Personal → Created by you**. If your interface differs, ask the original chat for the existing Site’s plugin card. Use the plugin associated with your own Site.

Open a fresh private chat, select the plugin and ask the following question.

> Use my OptiEVE plugin to run connection_status. Tell me which characters are connected and what access they granted. Do not change any settings or save wallet history.

Compare the result with your dashboard before asking for financial data. Try “What’s in my training queue?” or “Which of my market orders expire next?” Connected characters in the desktop app stay on that computer. Each Site keeps its own records.

### If something goes wrong

| Symptom | What to check |
|---|---|
| Sites or plugin creation is unavailable | Check that your plan and workspace permit both. Ask a workspace admin if necessary. The Windows downloads work without ChatGPT. |
| Setup was interrupted | Continue in the same chat and identify the existing Site. Ask which step failed. Reuse its identity, database and key. Avoid creating a second Site or replacing a key to resolve a build error. |
| EVE rejects the callback | Compare the exact scheme, hostname and path in step 2 against the EVE registration. Check for an extra slash. |
| A report needs more access | Check the EVE registration, then use **Add a character or change access** and choose all permissions you want to retain. **Reconnect** keeps the existing set. |
| ChatGPT shows no tools | Confirm the owner published the Site with MCP enabled. Ask for the existing plugin card and check installation in a new chat. |
| Tools work but no characters appear | Check the Site, ChatGPT account and workspace. Complete EVE sign-in on that hosted dashboard. |

OptiEVE reads EVE data without changing game state. Its wallet history tools can save or clear records inside OptiEVE. Saved history starts disabled. Chat results and backups can outlive a disconnect. **Disconnect and erase history** removes the selected connection and history and cancels pending sign-ins in the active instance only. To revoke access at EVE, visit [Authorized Applications](https://developers.eveonline.com/authorized-apps).

## Updating an existing Site

Use a fresh Source ZIP in the original Site conversation. Ask for an update to that specific Site. Keep its private audience, sign-in gateway, database, encryption key, origin, EVE registration and plugin. Review migration and backup requirements before approving any update. Apply only pending migrations in order. Never share backups in chat. Restoring code alone cannot undo a database change.

After publishing, repeat the connection check in step 4. If the deployment needs investigation, the Source ZIP includes README.md, SECURITY.md and the dashboard, operations and tool guides under docs. Share only redacted error descriptions.
