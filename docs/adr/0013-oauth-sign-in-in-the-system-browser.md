# OAuth sign-in happens in the system browser, with a loopback listener

For the authorization code grant of an Auth configuration, HttpDesk opens the identity provider's page in the user's own browser and receives the redirect on a listener bound to the loopback address and port named in the configuration's `Redirect URL`. The JetBrains HTTP Client instead shows the login in an embedded browser and intercepts the navigation, so it accepts any redirect URL and never listens on it. We depart from that deliberately: some providers (Google among them) refuse embedded browsers, and the user's password manager, passkeys and existing sign-in live in their real browser, which is also what RFC 8252 recommends for native apps.

## Considered options

- **An embedded webview window that intercepts the redirect, as JetBrains does.** Rejected: it accepts every Rider-written configuration, but fails at providers that block embedded browsers and makes the user type credentials into a window that has none of their saved sign-ins.
- **System browser, falling back to an embedded window for non-loopback redirect URLs.** Rejected: two sign-in paths to build and explain, and the fallback has the embedded window's problems exactly where the user can't see why.

## Consequences

- An Auth configuration whose `Redirect URL` is not `http://localhost:port/…` or `http://127.0.0.1:port/…` works in Rider and is refused by HttpDesk at send time, with the reason. The JetBrains docs' own example is a localhost URL, so we expect this to be rare.
- If the redirect port is already in use, sign-in fails with that reason; HttpDesk never picks another port, because the provider only accepts the registered one.
- The listener exists only while a sign-in is in progress: it accepts one callback on the configured path, checks `state`, and closes on callback, cancel or timeout.
