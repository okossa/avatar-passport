# Avatar Passport, version 0.4 (draft)

**Status:** draft for discussion. The wire format is version 2 (`v: 2`).
**Goal:** a visitor walks from one independently built web world into another and arrives as the same person, with the same avatar, without accounts or a central server. Nobody can arrive as someone else, and no world can take someone's identity.

The key words MUST, SHOULD and MAY are used as in RFC 2119.

## 1. The idea

Every visitor has a **passport**: an Ed25519 key that lives in their own browser, on their **home page** (the first world they visited, or any site that offers `hop.html`). Their **visitor id** is the SHA-256 of the key's public half.

When they step through a portal, their browser signs a short **ticket** on the home page: "visitor *X*, called *Ada*, wearing the avatar with hash *H*; for world *B* only; valid for 3 minutes". It travels in the destination's URL fragment. World B checks it alone: the key in the ticket hashes to the id, and the signature matches. It needs no list of trusted worlds and asks nobody.

Worlds can sign **stamps** onto the passport. The visitor carries them and chooses which to show. Each world decides whose stamps it believes. That is the only place where trust between worlds plays a part.

## 2. Roles

| Role | Needs | Does |
|---|---|---|
| **Home page** | Static files: `hop.html`, `passport.js`, `home.js` | Keeps the key, signs tickets, holds the stamps. All of it runs in the browser. |
| **World with a server** | `GET /api/passport`, `/assets/`, a database | Checks tickets on the server, accepts each once, signs stamps. Usually a home page too. |
| **World without a server** (one HTML file, like the starter world) | Nothing | Checks tickets and stamps in the browser, sends visitors on through their home page. |

## 3. The ticket (wire format, version 2)

`base64url(body) "." base64url(signature)`, where `body` is UTF-8 JSON and the signature is **Ed25519** over the ASCII bytes of the first part (the base64url string, not the decoded JSON).

```json
{
  "v": 2,
  "typ": "ticket",
  "sub": "3f1c…64 hex characters…9a",
  "home": "https://hub.example",
  "aud": "https://lanterns.example",
  "name": "Ada",
  "avatar": "a4d2…64 hex characters…0e",
  "holder": "https://dressing-room.example",
  "iat": 1766245200000,
  "exp": 1766245380000,
  "jti": "4c9V1m2oZbqU0w1x",
  "key": "<base64url of the 32-byte public key>"
}
```

| Field | Rule |
|---|---|
| `v`, `typ` | `2` and `"ticket"`. Everything that is signed in this protocol has its own `typ`, and a reader MUST refuse any other, so one thing can never pass as another. |
| `sub` | The visitor id: SHA-256 of the visitor's first public key, 64 lowercase hex characters. |
| `home` | Origin of the visitor's home page. |
| `aud` | Origin of the one world the ticket is for. |
| `name` | Display name, at most 60 characters, or `null`. |
| `avatar` | SHA-256 of the avatar file (a VRM), or `null`. |
| `holder` | Origin that serves the file at `/assets/<avatar>.vrm`. `null` means the home page. |
| `iat`, `exp` | Milliseconds since 1970. `exp - iat` MUST NOT exceed 3 minutes. |
| `jti` | Random id, at most 64 characters. |
| `key` | The public key that signed this ticket. Left out when `passkey` and `browser` are there (section 6). |

A ticket MUST NOT carry any rank, role, permission or sign-in token, and MUST be under 6000 characters.

## 4. Travelling

**Leaving.** A world opens `<home>/hop.html#to=<destination URL>`. It MAY add `&news=` with stamps and a look to take home (section 8.3). A visitor on their home page takes the same way.

**The hop.** The page signs a ticket for the destination and replaces itself with `<destination>#handoff=<ticket>&stamps=<…>&hide=<…>`. Lists are joined with `*`. The whole fragment SHOULD stay under 16 KB: newest stamps first, as many as fit. The hop MUST:

- refuse to run inside a frame (also send `Content-Security-Policy: frame-ancestors 'none'`);
- go on without a question only to a world the home page lists (`worlds` in `/api/passport`) or one this visitor agreed to before;
- otherwise ask, once per world, saying which world it is and what it will see;
- take its time from its own web host, not from the visitor's clock.

**Arriving.** On load, a world:

1. MUST take these parts out of the address bar at once (`history.replaceState`).
2. MUST check the ticket (section 5), and MUST let the visitor in as a guest if any check fails.
3. MUST NOT put the ticket in an address when it hands it to its own server, because addresses end up in logs. The reference sends it in the first WebSocket message.
4. SHOULD ask "is that you?" when this browser is already known here by another passport, or when it is new here and the home page is not one the world lists. Anyone can put their own ticket in a link; without the question, whoever opens it becomes that person here.

## 5. Checking a ticket

A reader MUST check all of this, and refuse the ticket at the first failure:

1. `v` is 2, `typ` is `"ticket"`, and it is under 6000 characters.
2. `aud` is the reader's own origin.
3. `exp` is in the future, `iat` is not more than 60 seconds in the future, and `exp - iat` is at most 3 minutes.
4. `sub`, `jti`, `home` and `holder` are well formed. Origins are `https:` (or `http:` on localhost).
5. **The key belongs to the id:** SHA-256 of `key` equals `sub`, or the two certificates of section 6 lead from `sub` to the key.
6. The signature verifies with that key.
7. A world with a server MUST also refuse a `jti` it has accepted before from this `sub`, and MUST do all of this on its server.

Then it MUST clean `name`: remove control characters, invisible characters and text-direction overrides, and trim it to 60 characters.

**The time.** A visitor's clock is often wrong. A one-page world reads the time from the `Date` header of its own page (plus `Age`, when a cache answered) and falls back to the visitor's clock.

**Links to accounts.** A world with accounts links the account in this browser to `sub`. If that account belonged to another passport, it MUST NOT move that person's history to the new one.

## 6. Passkeys: another device, or a cleared browser

The first key (K0) cannot be copied out of its browser. A passkey (P) can speak for it. Two certificates connect them:

| Certificate | Signed by | Says |
|---|---|---|
| `passkey` | K0 | "Passkey P may speak for this visitor." `{ v, typ: "passkey", k0, key, rp, iat }`: the P-256 public key and the site it belongs to |
| `browser` | P, as a WebAuthn assertion | "Browser key K1 may sign tickets for 30 days." `{ v, typ: "browser", key, iat, exp }` |

`browser` has four parts: `body.authenticatorData.clientDataJSON.signature`, all base64url, the signature as raw `r ‖ s`. The WebAuthn challenge is the SHA-256 of `body`. A ticket signed by K1 carries both certificates instead of `key`. A reader MUST check:

1. SHA-256 of `k0` equals the ticket's `sub`, and K0 signed the `passkey` certificate.
2. `clientDataJSON` has type `webauthn.get`, the right challenge, and an `origin` equal to the ticket's `home`.
3. `authenticatorData` starts with the SHA-256 of `rp`, and its "user present" and "user verified" flags are set.
4. P signed the assertion, the certificate has not run out, and it lasts at most 30 days.
5. K1 signed the ticket.

The `passkey` certificate is public but has to be somewhere a new browser can find it. The reference home page keeps it on its server, by passkey id. The passkey's user handle is the visitor id, and the new browser MUST compare the two, so a server that hands out the wrong certificate is noticed.

## 7. The avatar

A world's server MUST NOT fetch the avatar: the address comes from a stranger. **The visitor's browser** fetches `<holder>/assets/<avatar>.vrm` (served with `Access-Control-Allow-Origin: *`) and hands it to the world like any upload. Before it is parsed or shown, the file MUST:

- be at most 10 MB (stop reading past the cap) and start with the glTF binary header;
- have the SHA-256 named in the ticket;
- point to nothing outside itself;
- fit the world's budget, read from the file's description. The reference uses 70,000 triangles, 256 bones, 32 meshes, 32 materials, textures at most 4096 px a side and 20 million pixels together.

A world MAY refuse any avatar and SHOULD then use a default one. A refused avatar never stops the visitor arriving.

**Names are not unique.** Wherever a person can be picked out, worlds SHOULD show a short code derived from `sub` (`9HZ-EUF`).

## 8. Stamps

A stamp is whatever a world wants to write on a visitor's passport: "crossed the Bridge of Wits", a title, a score. The protocol only guarantees who wrote it and for whom.

### 8.1 Format

Signed by the awarding world's own key, in the same two-part form as a ticket.

```json
{ "v": 2, "typ": "stamp", "iss": "https://bridge.example", "kid": "24024c8b46d756eb", "sub": "3f1c…9a",
  "id": "champion", "text": "Crossed the Bridge of Wits", "data": { "time": 41.2 }, "iat": 1766245200000, "exp": null }
```

| Field | Rule |
|---|---|
| `iss`, `kid` | The world that awarded it, and which of its keys signed it. |
| `sub` | The visitor it was awarded to. |
| `id` | `a-z 0-9 . _ -`, 1 to 40 characters, unique within `iss`. The same `id` again replaces the stamp. |
| `text` | At most 140 characters, cleaned like names, shown as plain text. |
| `data` | Optional JSON, at most 1 KB. Untrusted input. |
| `exp` | Optional (`null` = no end). |

### 8.2 A world's keys

`GET <world>/api/passport`, with `Access-Control-Allow-Origin: *`:

```json
{ "v": 2,
  "keys": [
    { "kid": "24024c8b46d756eb", "alg": "Ed25519", "key": "…", "validFrom": null, "retiredAt": null, "revoked": false },
    { "kid": "9b0f…", "alg": "Ed25519", "key": "…", "validFrom": 1760000000000, "retiredAt": 1766000000000, "revoked": false }
  ],
  "worlds": ["https://eyekon.example"] }
```

A stamp counts only if its `iat` lies between the key's `validFrom` and `retiredAt`. A key that leaked is `revoked`: its thief could back-date stamps, so nothing it signed counts any more. `worlds` are the worlds this home page sends visitors to without asking.

### 8.3 Travelling

The visitor carries their stamps in the fragment next to the ticket. A world that awards one gives it to the visitor's home page as `news` on the next hop, and keeps a copy to offer again. A world MAY add a **look** to the news: `{ typ: "look", iss, kid, sub, name, avatar, iat, exp }`, signed like a stamp and valid for 3 minutes, saying which name and avatar the visitor now goes by there. That is how an avatar changed in one world is worn in the next.

The home page MUST check signatures, and MUST take news only from worlds it lists or this visitor has travelled to. Otherwise anyone could push stamps onto a passport with a link.

### 8.4 Checking and trust

A reader keeps a stamp only if `sub` is the ticket's `sub`, `iss` is a world it listed itself, the signature verifies with the key named by `kid`, and it hasn't expired. A server MUST NOT fetch keys from a world it doesn't list. A stamp is never re-signed. At most 20 stamps from one world are kept, the newest.

```json
{ "https://hub.example": "count", "https://new-world.example": "show", "*": "ignore" }
```

`count`: believed, scripts may act on it. `show`: displayed, marked as not vouched for. `ignore`: dropped, the default. A world always counts its own.

### 8.5 The visitor chooses

The visitor hides any stamp on their passport page. A world shows only the foreign stamps the visitor brought this time. `hide` names the destination's own stamps they would rather not show there.

Stamps aren't money (nothing stops two worlds acting on the same one) and aren't a ban list (the visitor could simply not show them).

## 9. Declaring support

```html
<meta name="avatar-passport" content="2">
```

Any world that checks tickets can receive visitors: nobody has to be asked. `worlds.json` is a list for people looking for worlds to visit or link to. Each home page chooses for itself which worlds it sends visitors to without asking (`worlds` in `/api/passport`).

## 10. Checklist for world builders

- **Home page code is the crown jewels.** Any script on that origin can sign while the page is open. Keep third-party scripts off it, and don't let visitors upload HTML there.
- **World signing key.** Never derive it from a short or example secret. The reference refuses to sign with one, and refuses stamps signed with a key derived from a known example.
- **Strings.** Treat every field as untrusted text: `textContent`, never `innerHTML`.
- **Fetching.** `redirect: 'error'`, a timeout, a size cap, no cookies, no referrer.
- **Never** grant a rank, a role or access to anything private because of a ticket.

## 11. Threat model

| Threat | Protection |
|---|---|
| Editing a ticket | Signature (5.6) |
| Taking over someone's id, by any world or person, before or after they first visit | The id is the hash of their key (5.5) |
| A ticket seen in a log, an address bar or a screenshot | One world, 3 minutes, out of the address bar at once, never in a request address; once only on worlds with a server |
| Passing one signed thing off as another | A `typ` for each (3) |
| Stealing the key | Non-extractable, on the home page's origin only |
| A fake or foreign passkey | Two certificates, bound to the id, the site and the person's presence (6) |
| A stranger's ticket in a link | The world asks first (4) |
| Using the hop to redirect or to find out who someone is | It asks before going to a world the visitor doesn't know, and refuses frames |
| Making a world's server fetch an address of the attacker's choice | It never fetches an avatar, and fetches keys only from worlds it lists (7, 8.4) |
| Swapped, huge or malformed avatar files | Hash, size, header, budget, all before parsing (7) |
| Forged, copied, back-dated or endless stamps | Signature by the awarding world's key, `sub` inside it, key dates, 20 a world (8) |
| Pushing stamps or a look onto a passport | Taken only from worlds the visitor went to (8.3) |

**Not covered.**

- One-page worlds can't enforce single use. They have one player, so a thief only sees the visitor's data in the thief's own browser. A world that shows visitors to each other needs a server.
- On a world with a server, a ticket stolen before the visitor uses it still works, once, within 3 minutes.
- Malicious code on the home page can sign while it is open.
- Whoever holds a stolen passkey-allowed browser can travel for up to 30 days. The first browser has no end date.
- Without a passkey, clearing the browser's storage loses the passport, and it stays on one device. Safari may clear it after 7 days without a visit.
- The home page must be online to leave as yourself.
- The id is the same everywhere, so worlds can compare notes. The world that holds an avatar sees which site asks for it.
- Look-alike names are made harder, not impossible.
- Moderation is per world, and a new passport is free.

## 12. Reference implementation

- `passport.js` (MIT, no dependencies): checks tickets and stamps, in browsers and in Node. Everything below uses it.
- `home.js` (MIT, no dependencies): the key, tickets, stamps and passkeys on the home page.
- `starter-world/index.html`: a complete world in one file. `inline.mjs` puts `passport.js` into it.
- `home/hop.html`, `home/passport.html`: the hop and the visitor's own page.
- `avatar-check.js`: the avatar budget of section 7, read from the file's description.
- `demo/serve.mjs`: a home page and two one-page worlds on your own computer.
- `test/`: what a world accepts and refuses, in Node and in Chrome.

A complete multiplayer world with a server runs at the two worlds marked `home` in `worlds.json`. Its code is not in this repository.
