# Avatar Passport

**One avatar across independent web worlds.** Walk through a portal into a world built by someone else, on another domain, and arrive as yourself.

- **Problem:** 3D worlds on the web share nothing, so your avatar stops at the edge of each one.
- **Solution:** your browser holds a key, and your id is the hash of that key. At a portal, your browser signs a 3-minute ticket. The next world checks it without asking anyone.
- **Result:** same avatar, same name, in every world that reads the ticket. No account, no central server.

<p align="center"><img src="images/trip.png" width="520" alt="Ada walks into a portal in World A. Her browser signs a ticket with her id, name and avatar hash. World B checks it, and the same Ada walks out."></p>

Status: draft 0.4. [Read the article](https://okossa.com/avatar-passport-one-avatar-across-independent-web-worlds-b5fccc433997) · [Read the spec](SPEC.md)

## Try it in a minute

Needs Node 20 or newer. Nothing to install.

```bash
npm run demo
```

Open http://localhost:4000, pick a name and an avatar, and travel to World A and World B.

## Add it to your world

Copy [`passport.js`](passport.js) next to your page:

```js
import { arrive, fetchAvatar, portalUrl } from './passport.js'

const visit = await arrive()                                      // checks the ticket, cleans the address bar
if (visit.ok) showName(visit.ticket.name)                         // a guest otherwise
if (visit.ticket?.avatar) wear(await fetchAvatar(visit.ticket))   // the VRM file, checked against its hash
location.href = portalUrl('https://next.example/', visit)         // at your portal
```

Starting from nothing? Copy [`starter-world/index.html`](starter-world/index.html), a whole world in one file. Change its name, replace the scenery in section 4, and put it on any HTTPS host.

**If visitors see each other,** check on your server too, and accept each ticket once:

```js
import { checkTicket } from './passport.js'

const { ok, ticket } = await checkTicket(token, { audience: 'https://my-world.example' })
if (!ok || await usedBefore(ticket.sub, ticket.jti)) return joinAsGuest()   // usedBefore: yours, remembers ids for 3 minutes
```

**To be a home page,** where visitors get their passport, serve these from your own domain:

| Address | File |
|---|---|
| `/hop.html`, `/passport.html` | [`home/`](home) |
| `/passport/passport.js`, `/passport/home.js` | [`passport.js`](passport.js), [`home.js`](home.js) |
| `/api/passport` | your public keys and the worlds you send visitors to without asking ([SPEC 8.2](SPEC.md#82-a-worlds-keys)) |
| `/assets/<sha256>.vrm` | the avatars |

[`demo/serve.mjs`](demo/serve.mjs) does all of this in one short file.

## Worlds

| World | What it is | Passport |
|---|---|---|
| [Airport Hub](https://openverse-hub-6dc7.eastus.cloudapp.azure.com/) | A terminal whose gates lead to other worlds. Multiplayer | ✅ home page |
| [Fan Lounge](https://eyekonworld.com/) | An unofficial KATSEYE fan hangout. Multiplayer | ✅ home page |
| [The Lighthouse Library](https://openverse-hub-6dc7.eastus.cloudapp.azure.com/lighthouse-library/) | A lighthouse with a room of curiosities on every floor | 🔜 planned |
| [Bridge of Wits](https://openverse-hub-6dc7.eastus.cloudapp.azure.com/bridge-of-wits/) | A quiz race across floating gardens | 🔜 planned |
| [Party Clash](https://openverse-hub-6dc7.eastus.cloudapp.azure.com/party-clash/) | A five-minute arena match against bots | 🔜 planned |
| [KATSEYE Summer Village](https://eyekonworld.com/katseye-village/) | An unofficial, fan-made village | 🔜 planned |
| [The Dressing Room](https://eyekonworld.com/dressing-room/) | Build your own avatar and save it as a `.vrm` | 🔜 planned |

**Built one? [Add your world](CONTRIBUTING.md#add-your-world).** Being listed is not needed to receive visitors: any world that checks tickets is part of this.

## What stops cheating

<p align="center"><img src="images/attacks.png" width="560" alt="Eleven attacks and what stops each one, from editing a ticket to tricking a server into a fetch."></p>

The limits are in the spec too: [what is not covered](SPEC.md#11-threat-model).

## What's in here

| File | What it does |
|---|---|
| [`SPEC.md`](SPEC.md) | The protocol and its threat model |
| [`passport.js`](passport.js) | Checks tickets and stamps, fetches the avatar. Browsers and Node, no dependencies |
| [`home.js`](home.js) | The home page side: the key, tickets, stamps, passkeys |
| [`avatar-check.js`](avatar-check.js) | Is an avatar small enough to draw? Reads the file's description only |
| [`starter-world/`](starter-world) | A complete world in one HTML file |
| [`demo/`](demo) | Three local sites to try it with |
| [`worlds.json`](worlds.json) | The worlds above, for programs |

License: [MIT](LICENSE)
