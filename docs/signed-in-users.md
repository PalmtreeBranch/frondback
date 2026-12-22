# Signed-in users

If your product has accounts, let it tell Frondback who is signed in. Nobody has to type or confirm an email address, and you know the report came from a real user.

Without this, everything still works. A bug report needs no email. An idea needs one, and is posted once the person opens the link they get.

## How it works

1. Your server makes a short-lived token for the signed-in user, signed with `FRONDBACK_IDENTITY_KEY`.
2. The form asks your server for that token when it opens.
3. Frondback checks the signature. The key never reaches the browser.

## Add the route

Return `{ "token": "..." }` for a signed-in user and `{ "token": null }` for everyone else. The token is a JWT signed with HS256:

```js
import { createHmac } from "node:crypto";

export function frondbackToken(user) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    sub: String(user.id),
    email: user.email,
    exp: Math.floor(Date.now() / 1000) + 600,
  })}`;
  return `${body}.${createHmac("sha256", process.env.FRONDBACK_IDENTITY_KEY).update(body).digest("base64url")}`;
}
```

Point the script at the route:

```html
<script src="https://feedback.example.com/widget.js" data-identity-url="/api/frondback" defer></script>
```

## Get these right

- Read the user from the session on your server, never from the request.
- Include `email` only if your product has verified it.
- Send `Cache-Control: no-store`, so one person's token is never served to another.
- Set `FRONDBACK_IDENTITY_KEY` where your product is hosted. It must match the one on the Frondback install.
