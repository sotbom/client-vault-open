# Releasing your own builds, with in-app updates

You only need this to publish your own version of the app to other people. To build it for yourself, see [CHANGE-IT-YOURSELF.md](CHANGE-IT-YOURSELF.md).

Do this once. After it, every merge to `main` builds the apps, uploads them to your Cloudflare account and every installed copy of Client Vault shows **"update available"** with **Update now** and **Download**. You never edit scripts or settings again when features are added.

Until these secrets exist, the build still works: it just skips the Cloudflare and signing steps, and the apps don't check for updates.

Keep every key, token and password to yourself. Paste them only into GitHub's secret settings (step 6), never into a chat.

## 1. Cloudflare account

Sign up at cloudflare.com. The free plan is enough.

## 2. Two switches in the Cloudflare dashboard

- **Workers & Pages**: open it once. If Cloudflare asks you to choose a `workers.dev` subdomain, pick one (for example your name). The update service will live at `https://client-vault-updates.<your-subdomain>.workers.dev`.
- **R2 Object Storage**: open it and turn it on. Cloudflare asks for a payment card even on the free plan. The free allowance is 10 GB of storage with free downloads; the workflow keeps only the newest 5 builds, which stays far below that.

## 3. Account ID

In the dashboard, open **Workers & Pages**. Copy the **Account ID** shown on the right side of the page.

## 4. API token (narrow permissions)

Profile icon → **My Profile** → **API Tokens** → **Create Token** → **Create Custom Token**.

- Token name: `client-vault-github`
- Permissions (all of type **Account**):
  - **Workers Scripts**: Edit
  - **D1**: Edit
  - **Workers R2 Storage**: Edit
  - **Account Settings**: Read
- Account Resources: Include → your account.

Create it and copy the token (Cloudflare shows it only once).

## 5. Two signing keys (on your Windows PC)

These prove the updates come from you. Back up all four files somewhere safe (for example a password manager or a USB stick). **If you lose them, installed apps can't take updates and have to be reinstalled.**

Install the tools once, in PowerShell:

```
winget install OpenJS.NodeJS.LTS
winget install EclipseAdoptium.Temurin.17.JDK
```

Close and reopen PowerShell, then:

**a. Windows update key** (asks you to choose a password):

```
npx --yes @tauri-apps/cli signer generate -w "$env:USERPROFILE\.tauri\client-vault.key"
```

This makes `client-vault.key` (private) and `client-vault.key.pub` (public) in `C:\Users\<you>\.tauri\`.

**b. Android signing key** (asks for a password and your name; alias stays `clientvault`):

```
cd $env:USERPROFILE\.tauri
keytool -genkeypair -v -keystore client-vault.jks -keyalg RSA -keysize 2048 -validity 10000 -alias clientvault
[Convert]::ToBase64String([IO.File]::ReadAllBytes("client-vault.jks")) | Set-Content client-vault.jks.base64.txt
```

## 6. Paste them into GitHub

Open your repository on GitHub → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**. Add each one (name exactly as written):

| Secret name | What to paste |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the token from step 4 |
| `CLOUDFLARE_ACCOUNT_ID` | the Account ID from step 3 |
| `TAURI_SIGNING_PRIVATE_KEY` | the whole contents of `client-vault.key` (open it in Notepad) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | the password you chose in step 5a |
| `TAURI_UPDATER_PUBKEY` | the whole contents of `client-vault.key.pub` |
| `ANDROID_KEYSTORE_BASE64` | the whole contents of `client-vault.jks.base64.txt` |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password from step 5b |
| `ANDROID_KEY_ALIAS` | `clientvault` |
| `ANDROID_KEY_PASSWORD` | only if you gave the key a different password from the keystore |

If you already release from another repository, use the **same** keys and the same Cloudflare account, or installed apps can't take the update. The workflow checks this before it publishes. Then take the secrets out of the old repository, so that only one of them can publish.

In a public repository, also open **Settings** → **Actions** → **General** and choose **Require approval for all external contributors**. Pull requests from forks never see your secrets, and nothing is published from them. Everyone can read the logs, and can download the files of a run.

## 7. Run it once

GitHub → **Actions** → **Build apps** → **Run workflow** (branch `main`). The first run creates the D1 database (`client-vault`), the R2 bucket (`client-vault-releases`) and the Worker (`client-vault-updates`) in your Cloudflare account, then publishes the apps.

Then install that build once on each device from the GitHub release. On Android, uninstall the old debug test app first, because it was signed with a different key. From then on, updates arrive inside the app.

## 8. Become the owner of the shared service (only if you use accounts)

People who connect their own Cloudflare don't need this. It is only for the older accounts, where you host the sync for others.

Make a one-time owner code on your own computer. Don't do it in a workflow: in a public repository, everyone can read the page of a run.

```
cd cloud/worker
npm ci
npx wrangler login
npx wrangler d1 execute client-vault --remote --command "INSERT INTO config (key, value) VALUES ('owner_code', 'XXXXX-XXXXX') ON CONFLICT (key) DO UPDATE SET value = excluded.value"
```

Put your database's id in `wrangler.toml` first (`npx wrangler d1 list` shows it), and don't commit it. Choose ten random letters and digits for the code, without I, L, O and U. In Client Vault, open **Account**, tap **Create account** and type the code as the invite code. It works once.

## Optional

- **Your own domain**: if you put the Worker on your own domain, add a repository **variable** (not secret) `CV_UPDATE_URL` with that address, e.g. `https://updates.example.com`. The device check uses the same variable to test that the app reaches the service.

## What runs where

- `.github/workflows/build.yml`: builds, deploys and publishes on every merge.
- `cloud/worker/`: the update service, accounts and encrypted sync (Cloudflare Worker), the D1 tables and wrangler config. The workflow makes a second R2 bucket, `client-vault-data`, for people's encrypted files.
- `scripts/check-update.mjs`: stops a build with another key or an older version, before anything is published.
- `scripts/publish-cloudflare.mjs`: uploads each build to R2, records it in D1 and removes builds older than the newest 5.
- `app-shell/updates.js`: the in-app update banner.
