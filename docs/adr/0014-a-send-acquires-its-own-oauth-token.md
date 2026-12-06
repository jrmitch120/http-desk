# A send acquires its own OAuth token, and the token stays in memory

A request that uses `{{$auth.token("name")}}` with no valid Acquired token gets one as part of the send: silently for client credentials, and through a browser sign-in the send waits on for authorization code. ADR 0007 says a dependency is never sent on its own (an unsent request behind a Request variable blocks the send), so this looks like a contradiction. It isn't the same case: the token request is not a request in the user's file but part of the Auth configuration of the environment they selected, the JetBrains HTTP Client acquires automatically by default, and users coming from Rider expect the same. `"Acquire Automatically": false` restores the blocking behaviour for a configuration. Acquired tokens, refresh tokens included, live in the Session only, following ADR 0009.

## Considered options

- **Block the send and make the user press Acquire, as with an unsent Request variable.** Rejected as the default: every expiry would interrupt work that Rider does unprompted. It remains available per configuration.
- **Persist refresh tokens in the OS keychain so sign-in survives a restart.** Rejected for the reasons ADR 0009 gives for History; to be revisited only together with persisting the Session as a whole.
- **Reacquire and resend when the API answers 401.** Rejected: it would send a non-idempotent request twice and hide real permission errors.

## Consequences

- An authorization code user signs in again after every restart of HttpDesk, though often without typing anything if the provider still has their browser session.
- Only a real send or the explicit Acquire actions acquire a token; previews, hover cards and copy-as-cURL never do.
- In a Run, client-credentials tokens are acquired as needed, but a request that would need a browser sign-in is a blocked send, so an unattended Run fails at once instead of waiting.
- The token request is not an Exchange and never enters History, because its response body is the token. Its latest attempt is kept per Auth configuration in the Session for debugging.
- Acquisition is not gated by Trusted workspace: it runs no code, and the client secret comes from the user's own private environment file.

## Amendment: a token is held for the values it was acquired with

An Acquired token is kept under its Auth configuration (the shared env file that supplied it, the environment and the configuration's name) and the fingerprint of the configuration's resolved values (its grant, with every `{{variable}}` resolved, and Use ID Token). Like the rest of the Session it is in memory only. A send uses a token only while its configuration still resolves to those values: once a key is edited or a variable it uses changes, that token, and its refresh token, are no longer used.

- **Test in the Environments window** acquires a token for the values in the form, saved or not, and keeps it under their fingerprint. A send uses it once the saved configuration resolves to the same values; edits that are never saved leave a token no send uses.
- **Several are held per configuration**, one per fingerprint, at most `HELD_PER_CONFIGURATION`; past that the oldest is dropped. The one for the values the configuration has now is the one a send uses.
- **Get token on a request always fetches a new one** (Force acquire), even while a valid token is held. A blocked send's Get token still uses Acquire or refresh.
