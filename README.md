# Client Vault

Client Vault turns the client work that arrives on WhatsApp (chat exports, copied messages, photos, documents, voice notes and links) into an Obsidian vault with one folder for each client and project.

It can also make an "AI-safe" copy of a chat: names, phone numbers, emails, amounts and other details are replaced on your device, so you can hand a clean file to any AI tool yourself, or share it straight from the app. There is no AI in the app.

For a quick question, copy a few messages in WhatsApp and paste them on Start. They become a short, clean draft that you can paste into any AI.

For Android and Windows, from one codebase (Tauri 2).

## Your data stays yours

- Chats are read on your device, and the vault is saved there.
- Syncing is optional. **Add my Cloud storage** sets up a private place in your own free Cloudflare account, for your phone and your PC. You copy one key, once, and the app does the rest. The first 1 GB needs no payment card. Cloudflare asks for one if you raise it to 10 GB, which is still free.
- Everything is encrypted on your device before it leaves it. Cloudflare stores it without being able to read it.
- Each device opens with a password, a PIN or nothing, as you choose.
- You can delete a file, a chat or everything, on one device or on all of them.
- The app sends no usage data. It only asks the publisher's update service whether there is a new version.

Save your recovery key. If you lose all your devices, that key and your storage's address are the only way back in.

## Get the app

Download the Windows installer (`.exe`) or the Android app (`.apk`, Android 7 or newer) from the Releases page. Windows warns about the installer because it isn't code-signed. Android asks you to allow installs from your browser.

Client Vault is still new, so keep your own copy of anything important.

## Change it yourself

You may use, change and share this code. [docs/CHANGE-IT-YOURSELF.md](docs/CHANGE-IT-YOURSELF.md) shows how to build your own version on GitHub without installing anything, and how to run it on your computer.

```
npm ci
npm run dev            # opens the app on your computer
npm test               # import, encryption and sync
```

- [How it works](docs/HOW-IT-WORKS.md): the parts, the encryption and the sync
- [Contributing](CONTRIBUTING.md)
- [Reporting a security problem](SECURITY.md)
- [Releasing your own builds](docs/RELEASING.md), with in-app updates

Client Vault is not made by or connected to WhatsApp, Obsidian, Cloudflare, Google, Anthropic or OpenAI. Their names belong to them.

## License

MIT, see [LICENSE](LICENSE). The Geist fonts in `prototype/fonts` have their own licence, the SIL Open Font License, beside them.
