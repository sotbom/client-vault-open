# How it works

## The parts

- `prototype/index.html` is the whole screen part of the app: one page in plain JavaScript, with no build step. The name is from its first days as a clickable prototype.
- `prototype/vault/` holds saving, encryption and sync, as plain scripts.
- `src-tauri/` is the Tauri 2 shell for Windows and Android, with the few things a page can't do: the device's key store, handing a finished file to another app, and requests to Cloudflare.
- `app-shell/` connects the page to the shell: saving files, and the update screen.
- `scripts/prepare-frontend.mjs` puts the page, its libraries and the service code into `dist/` before each build. Change `prototype/`, never `dist/`.
- `cloud/own/` is the sync service that the app installs in a person's own Cloudflare account.
- `cloud/worker/` is an older, shared service for people with an account, and for in-app updates. Whoever publishes the app can run it. Nobody needs it to use the app.

## Reading a chat

The import looks at what a file is, not at its name. It reads Android and iPhone exports, 12 and 24 hour times, either date order, messages of several lines, attachments, edits and deleted messages, and zips inside zips. One export is one item: a file that a message points at stays with that message, whole, also when it is a zip. Importing the same chat again adds only what is new.

## The AI-safe copy

Names, phone numbers, emails, amounts and links that give someone away are replaced on the device. Photos, documents and full links go in unless you take them out, and the app says which files go in as they are, because only text is cleaned. The vault always keeps every file. The words `Claude`, `Altium` and other tool names stay, unless someone in the chat has that name. The file is a zip, or one text file for apps that take no zip.

People who are only mentioned come out as `[name]`: an @mention, a name after a greeting or a title, a common first name with its surname, who WhatsApp says made the group or was added, and people from the other chats. There is no AI in the app, so some words can't be told from a name. Those are offered as chips under **Is this a name?**, and one tap takes them out. `20K` is a price or a resistor, so what stands around it decides (`isPrice`). The app always says that it can miss something. The word lists are `COMMON` and `FIRST_NAMES` in the page.

A label that stands alone on a message's first line, "My reply" or "Client reply", goes too, once the app shows the same speaker (`unlabel`). The chat itself keeps it.

**Declutter** in a chat's header opens the same clean-up for that chat alone, filed or not (`wfOpen`). Which chat was open there, and which step, is kept on the device for a day, locked like the rest, so a lock, an update or Android closing the app loses nothing (`wfKeep`, `wfBack`).

## The names that filing starts from

A group's name is the project. The client is who the chat shows it is: a contact saved as the client, "the client's name is …", the person the user greets, or the only other person. Where someone passes on what "the client" says, nobody in the chat is taken for it. Without a clear sign it is "Client A", and "Client B" when that is taken (`clientOf`, `suggestFor`). A chat with one person has that person as the client. The names are worked out again each time the form shows, until someone types over them (`autoOf`).

A group's name can hold a company's name, so the clean copy keeps only the words of it that the app knows as ordinary ones (`cutTitle`, `WORK_WORDS`), in the text, the folders and the file's name. One tap puts the whole name back.

## Before something leaves without Declutter

**Download vault** and **Copy** on a note hold real names, so the app stops first, counts what is in it and offers the clean copy (`leave()`). A note without private details is copied at once. Saving one original file from a chat only says so afterwards. On Android the file goes to the phone's side in pieces before the save window opens, is then written in one go and counted, and a file that isn't whole is removed (`SharePlugin.save`). When you add another way out of the app, send it through `leave()` or through the AI-safe copy.

## A quick draft

**Paste messages** on Start turns a few messages copied in WhatsApp into a short text for an AI: a question, one line on what it is, then the messages. It is cleaned like the AI-safe copy, and names that the app knows from other chats come out too. It reads copies from Android, iPhone and the computer, where the time comes before the date. A message copied alone has no name or time, and goes in as it is. **Mark mine** says which messages are the person's own, for chats where one account posts for both sides. For a question about the price, amounts can be shown in that draft alone. The text goes to the clipboard or to another app only on a tap, and nothing is saved unless the person keeps the messages. The code is under "a quick draft from copied messages" in the page.

## Encryption

- The first device makes a random 32-byte **vault key**. Everything saved or sent is locked with keys made from it (HKDF, AES-256-GCM), each tied to its place, so pieces can't be swapped.
- A **password** locks the vault key with Argon2id (64 MB, 3 passes). A **PIN** locks it with Argon2id and the device's own key store. **Nothing** uses the key store alone. The key store is Android Keystore or Windows data protection (DPAPI).
- Five wrong PINs delete the key from that device. The recovery key brings it back.
- The **recovery key** (160 random bits) can open the vault key too. The service only ever sees a proof made from it.
- On Windows, DPAPI doesn't stop someone who already uses the same Windows account. The app says so, and suggests a password there.

What Cloudflare can see: how many devices there are, when they sync, and how much is stored. It can't see names, messages or files. A dishonest service could hold data back, but not read it, change it or invent it.

## A vault in your own Cloudflare

The person makes a key on Cloudflare's page, which opens with the permissions filled in, and copies it. The app then creates a database (D1), a file store (KV) and the service, all called `client-vault-sync`, and touches nothing else in the account. A new web address can take a few minutes to open. The key stays in memory only.

The service holds one vault. A one-time setup pass makes it, once. After that a device needs its own long random pass, or the recovery key to get one. Everyone else gets the same refusal.

It stays inside Cloudflare's free plan: about 950 MB of files, 950 file pieces a day (the rest goes up the next day) and ten devices.

**Up to 10 GB.** The person turns on R2 in their Cloudflare account, which needs a payment method there, and copies one more key. New files then go to R2, and older ones are read from where they are. The app stops 1 GB before the free 10 GB unless the person chooses another limit. Cloudflare has no spending limit of its own.

**Whose Cloudflare account it is.** During setup, and whenever a key is used later, the app asks Cloudflare who is in the account (`Setup.who()`) and shows the email under Account > My Cloud storage. With several people in one account it can't tell which of them made the key, so it says that and shows the account's name. Storage set up with 0.2.9 or older, or a setup where Cloudflare didn't answer, gets a button there that asks for one more key, which can only read. Once the email is known, the button is gone. The email, and the name of an older sign-in, are items in the vault: locked, on every linked device, and never in the AI-safe copy.

**Another device** joins with a code that is good for ten minutes, or with the recovery key.

**A phone scans it.** Add a device shows a QR code with the storage address and that same code, and nothing more. The phone app films it with its own scanner (`prototype/vault/scan.js`), so nothing is typed. The pictures are read on the phone, in a worker, and never kept. The camera runs only while the scanner is on screen, and Android asks for it the first time. Typing works everywhere, also without a camera. The code is drawn with [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT) and read with [jsQR](https://github.com/cozmo/jsQR) (Apache 2.0).

**Moving a vault** into it is a copy, made on the device. The old one is only read, the app compares everything at the end, and it can go on after a stop.

`VERSION` in `cloud/own/worker.js` says how new an installed service is. When a feature needs a newer one, the app asks for a key once and puts the new code in place. Tables are only added, never changed.

## Making room

- **Archive** takes a chat out of the list and deletes nothing.
- **Free up this phone** removes files from one device, and only those that the cloud has just confirmed. They open from the cloud on a tap.
- **Delete everywhere** goes through `desk.remove()` in `prototype/vault/desk.js`, which keeps files that another chat still uses. The change is sent first, and then the service is asked to delete the files. A device that is offline clears itself when it next connects.

## Sync

What is in the vault is split into small items. After each change the app compares them with the last saved state and sends the differences, each with a stamp. For one item, the later stamp wins. Messages, files, links and notes are named by their content, so adding on two devices keeps both. Leaving something out never deletes it elsewhere.

When you add a new kind of data, add it to `flatten()` and `place()` in `prototype/vault/state.js`, or it is neither saved nor synced. `cloud/own/worker.js` and `cloud/worker/src/accounts.js` speak the same language to `sync.js`, so change them together.

## The look

Everything uses the tokens at the top of the page's CSS. The light and dark values appear twice, once forced and once by system setting, so change both. Animate only `transform` and `opacity`, because the app has to run well on modest phones.

## Tests

- `npm test`: reading chats, the AI-safe copy, encryption, and several devices syncing through the real service code, with a pretend Cloudflare.
- `cd cloud/worker && npm ci && npm test`: the shared service.
- `tests/ui/`: walks through the screens in Chrome, in light and dark, on phone and desktop sizes. It fails on script errors, requests to the web and sideways scrolling.
- `tests/device/`: starts the real app on Windows and in an Android emulator.

All chats and names in the tests are made up. Never commit a real chat.
