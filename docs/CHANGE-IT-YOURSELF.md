# Change it yourself

You can make your own version of Client Vault. Nothing in it depends on the people who made this one: your version connects to your own Cloudflare account in the same way.

## The easy way: let GitHub build it

You need a free GitHub account and nothing on your computer.

1. Press **Fork** at the top of this repository.
2. In your copy, open **Actions** and allow workflows.
3. Change what you like, for example with the pencil button on a file.
4. In **Actions**, choose **Build apps**, then **Run workflow** on `main`.
5. When it finishes, your Windows installer and Android app are under **Releases** in your copy.

Without signing keys, the Android app is a debug build, and each new one has to replace the last: uninstall the old one first. **Uninstalling deletes the vault on that phone**, so sync it or download it before you do. With your own signing key, new builds install over old ones. [RELEASING.md](RELEASING.md) explains how.

## Give it its own name

To have your version beside the original on the same device, it needs its own app ID and name:

```
node scripts/rename-app.mjs com.example.myvault "My Vault"
```

Do this once, before you first install it. A later change makes it a different app, with an empty vault.

## On your computer

You need [Node.js](https://nodejs.org) 22 and what [Tauri lists for your system](https://v2.tauri.app/start/prerequisites/).

```
npm ci
npm run dev            # opens the app
npm run build:windows  # Windows installer
npm run build:android  # Android debug app, needs the Android SDK and NDK
npm test
```

You can also open `prototype/index.html` in Chrome or Edge to look at the screens. Accounts, syncing and saved keys only work in the app.

## Where things are

| To change | Look in |
|---|---|
| Screens, words and colours | `prototype/index.html` |
| Reading chats, and the AI-safe copy | `prototype/index.html` |
| Encryption, saving and syncing | `prototype/vault/` |
| The sync service in a person's Cloudflare | `cloud/own/` |
| Setting that service up from the app | `prototype/vault/cloud.js` |
| The logo | `app-shell/icon/`, then `npx tauri icon app-shell/icon/icon.json` |

If you change `cloud/own`, the app installs your version of it the next time someone sets up a vault with your app.
