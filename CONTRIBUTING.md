# Contributing

## Add your world

Open a pull request that adds it to the end of [`worlds.json`](worlds.json) and to the table in the [README](README.md#worlds):

```json
{
  "name": "Paper Lantern Orchard",
  "url": "https://lanterns.example/",
  "by": "Ada",
  "blurb": "A slow walk among floating lanterns.",
  "passport": "reads"
}
```

| `passport` | Means |
|---|---|
| `reads` | It checks tickets, so visitors arrive as themselves |
| `home` | It also gives visitors a passport (`hop.html`) |
| `planned` | It can be visited, and doesn't read tickets yet |

- It opens in a browser over HTTPS, without an install.
- It's yours, or you may list it.
- Being listed is not an endorsement, and each world moderates itself. Worlds that are broken, harmful or misleading are taken off the list.

## Change the protocol

Open an issue first and say which problem it solves. A change to [`SPEC.md`](SPEC.md) comes with the code and a test. Anything that would make existing worlds refuse new tickets needs a new version of the wire format.

## Change the code

```bash
npm test                 # Node only
npm install && npx playwright install chromium
npm run test:browser     # the whole trip in Chrome
```

After changing `passport.js` or `avatar-check.js`, run `npm run inline`: it copies them into the starter world.

## Found a security hole?

Please don't open a public issue. Use "Report a vulnerability" in the repository's Security tab.
