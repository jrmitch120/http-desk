# Shared auth and headers are written into each request, never inherited

A user who wants the same authorization or header on many requests has to repeat it in each one, and the obvious fix, a file- or folder-level default that HttpDesk applies when sending, is what other HTTP clients do. We decided against it: every request carries its own `Authorization` and header lines, and HttpDesk only helps write them, across many requests at once and when a request is created. Neither Rider nor VS Code has inherited auth or headers, so an inherited value would not be sent when the same file is run there, and the core principle is that files keep working unmodified in both editors.

## Considered options

- **An HttpDesk-only file- or folder-level default applied at send.** Rejected, and not merely deferred. Every HttpDesk-only line so far is either inert elsewhere (a description, a turned-off section) or fails loudly (API key auth). An inherited tenant or `Accept` header would be the first construct that changes what a request means in another editor without failing: the request is sent, to the wrong tenant or for the wrong format.
- **Write-through now, inheritance later as an opt-in.** Rejected for the same reason; an opt-in still produces files that mean something different elsewhere.

## Consequences

- Changing a shared value later is another edit of many requests, so a Multi-request edit must be cheap and reviewable, and a value that changes often belongs in a variable the requests refer to.
- Renaming an Auth configuration must be able to update the `{{$auth.token("name")}}` references to it, since those are now written in many requests.
