# Contributing

Bug reports, ideas and pull requests are welcome.

- **Never post a real chat**, a real person's name or number, a recovery key or a Cloudflare key, in an issue, a picture or a test. Make up a small example that shows the problem.
- For a problem with setting up Cloudflare, **Copy the result** in the app gives a short report without keys, names or addresses.
- Run `npm test` before a pull request. Every pull request also builds both apps and walks through the screens.
- Keep the app free of web requests, except to Cloudflare for syncing and to the update service. The content rules in `src-tauri/tauri.conf.json` and the tests hold it to that.
- Keep words on screen short and plain.

For a security problem, see [SECURITY.md](SECURITY.md) instead of opening an issue.
