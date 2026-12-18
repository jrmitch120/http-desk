# OpenAPI imports keep their generated base and update by three-way merge

Generated `.http` files are meant to be edited: example values, headers, scripts, whole new requests. So bringing an OpenAPI import up to date with a changed spec must keep those edits. We decided that every OpenAPI import writes an `openapi-import.json` into its folder, committed alongside its Request files, holding the spec's source, the import's options, the operations picked and the *base*: each request exactly as the import generated it. Update import is then a three-way merge per request, matched to its operation by `# @name`. What only the spec changed is updated, what only the user changed is kept, and where both changed the same part the user chooses in a review step before anything is written.

## Considered options

- **Overwrite the files (what import did before).** Rejected as the update path: it throws away every customisation. It stays available as Replace.
- **Two-way, the user's file always wins.** Rejected: it can only add new operations, so a changed parameter or body schema never reaches an existing request. It is used once, to adopt a folder generated before the record existed, since that folder has no base.
- **Store a copy of the spec and regenerate the base from it.** Rejected: whenever HttpDesk's generator changes, the regenerated base differs from what was actually written, and every request shows spec changes that never happened.
- **Keep the record outside the workspace (app settings).** Rejected: a teammate who clones the repository couldn't update the import, and the base would drift from the committed files.

## Consequences

- An extra JSON file sits beside the generated files. Rider and VS Code ignore it, and it changes nothing about how the `.http` files are read.
- `# @name` is now the link from a request to its operation: renaming it makes the request the user's, and an operationId renamed in the spec is seen as one operation removed and another added.
- The merge compares parsed requests, never their text: each query parameter and header is its switch, its value and its description, each merged on its own, so turning a parameter on is one change however its line moves. Repeated names match by position among their namesakes; order is not a change. Only requests the merge changes are rewritten.
- A folder holds at most one OpenAPI import, and its Request files are those directly in it. A `@name` found twice there belongs to the import in the file the base says it was generated in; other copies are the user's.
- Grouping is fixed for an import; changing it is a Replace, because moving requests between files would defeat the merge.
