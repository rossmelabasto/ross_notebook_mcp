# Architecture

ross_notebook_mcp is a thin layer between an MCP client and the [API v1 of Notebook](https://github.com/rossmelabasto/ross_notebook/blob/main/docs/API.md). It keeps no data and no index of its own.

```
MCP client ──stdio──────────▶ ross_notebook_mcp ──HTTPS, Bearer nbk_…──▶ Notebook /api/v1 ──▶ SQLite
           ──HTTP, own key──▶
```

| File               | What it does                                                                         |
| ------------------ | ------------------------------------------------------------------------------------ |
| `src/cli.ts`       | Reads the configuration, checks the token and starts one transport                   |
| `src/config.ts`    | Environment variables and flags                                                      |
| `src/server.ts`    | Tools, resource, schemas and descriptions: everything the model sees                 |
| `src/notebook.ts`  | HTTP client: timeouts, size limit, validation of answers, errors written for a model |
| `src/untrusted.ts` | The notice that goes with note text, and the removal of invisible characters         |
| `src/http.ts`      | Streamable HTTP on this machine                                                      |

## Protocol

It implements the [2026-07-28 revision of MCP](https://modelcontextprotocol.io/specification/2026-07-28) with version 2 of the official TypeScript SDK. That revision removed the `initialize` handshake and the sessions: every request says its protocol version and stands alone. Clients that still speak the 2025 revisions get the same tools from the same code, and the tests cover both.

## Tools

| Tool           | Scope   | Answer                                                               |
| -------------- | ------- | -------------------------------------------------------------------- |
| `search_notes` | `read`  | Up to 10 fragments with their note id, and a link to each note       |
| `read_note`    | `read`  | A note in parts of 8,000 characters, with `next_cursor`              |
| `list_notes`   | `read`  | Notes by last change, with `next_cursor`, and the list of subjects   |
| `add_note`     | `write` | The new note. Exists only with `--allow-writes` and a token that can |

There is also a resource template, `notebook://notes/{id}`, so a client can attach a note without a tool call. Search results link to it.

Decisions:

- **Few tools.** The subjects come inside `list_notes` instead of having their own tool, and an unknown subject answers with the ones that exist. Every extra tool is one more way to choose wrong.
- **Structured output.** Each result has a schema and is sent as `structuredContent` and as the same JSON in text, for clients that ignore the first.
- **Search is ranked, not paginated.** Page two of a ranking is mostly noise. The model does better with another query, and the empty result says so.
- **Errors are for the model.** Failures return `isError` with a sentence about what to do next: wait 7 seconds, use another id, ask the user for a new token. Those sentences are written here. The error text of the remote server is never repeated, because it would be one more place to inject instructions.
- **No automatic retries.** Adding a note is not idempotent. If a write gets no answer, the message says the note may exist and how to check.

## Trust

There are three parties: the person, the model, and whatever ended up inside a note. Notes include pasted chats, web pages and photos, so their text can come from anyone.

What the code guarantees, whatever a note says:

1. **Without `--allow-writes` there is no write tool.** The server also refuses `--allow-writes` when the token is read only, and Notebook checks the scope again on each request.
2. **There is no tool to edit, delete, export or send.** The server only talks to the configured Notebook and does not follow redirects.
3. **Note text cannot change the structure of a result.** It travels as a JSON string, so it cannot close its field and pretend to be another message.
4. **Invisible text is removed**: control characters, bidirectional controls, zero-width spaces and the Unicode tag characters used to hide instructions. Emoji joiners stay.
5. **Sizes are limited**: 8,000 characters per part, 10 fragments per search, 1 MB per answer.
6. **A note added through a token carries the token's name as its sender**, in Notebook and in every later read. Text written by an assistant does not pass for text written by the person.

What it only makes less likely: each result starts with a notice that the text is data, and the server instructions say the same. A model can still obey a note. [The evaluation](evaluation.md) measures how often.

What it does not prevent:

- A model that repeats false information from a note, or that is talked into a bad answer.
- With `--allow-writes`, a model that saves a note because another note asked for it. The client should ask the person before each call of `add_note`, and the tool is annotated as not read only so that it can.
- Damage through **other** tools. If the same client can send mail or run commands, a note can try to use them. The protection for that is in the client: its permissions and what it approves by itself.
- The provider of the model reading the notes. What a tool returns becomes part of the conversation.

## Tokens

A personal access token of Notebook has a scope (`read`, `write` or both), expires in a year at most, and can be revoked in the account menu. Notebook stores its SHA-256 only. This server reads it from the environment or from a file, never prints it, and refuses to send it over plain HTTP outside this machine.

## Streamable HTTP

`--http <port>` listens on `127.0.0.1` only, for clients on the same machine that cannot start a process. It checks `Host` and `Origin`, which stops a web page from reaching it through DNS rebinding.

Clients send a separate key, `NOTEBOOK_MCP_KEY`, and not the Notebook token. The specification forbids accepting a token that was issued for another service and passing it on, since that hides who is calling and defeats the audience check. It serves one person: everyone with the key reads the same notes.

## Next step: OAuth for remote clients

Not implemented. This is the design for clients that connect from outside, such as claude.ai, with each person signing in to their own notes.

Notebook would be both the authorization server and, at `/mcp`, the resource server. MCP follows OAuth 2.1:

1. A request without a token gets a 401 with `WWW-Authenticate: Bearer resource_metadata="…", scope="read"`.
2. `/.well-known/oauth-protected-resource/mcp` ([RFC 9728](https://datatracker.ietf.org/doc/html/rfc9728)) names the authorization server and the scopes.
3. `/.well-known/oauth-authorization-server` ([RFC 8414](https://datatracker.ietf.org/doc/html/rfc8414)) describes it: authorization code only, PKCE with S256, and `authorization_response_iss_parameter_supported`.
4. The client identifies itself with a [Client ID Metadata Document](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration#client-id-metadata-documents): its `client_id` is an HTTPS URL that Notebook downloads. That download is a request to an address chosen by a stranger, so it needs the same protection against private addresses as the webhooks in [ross_hooks](https://github.com/rossmelabasto/ross_hooks). Dynamic registration is deprecated in this revision and would be left out.
5. The person signs in with the existing session and sees the client's domain and the scopes on a consent page. `write` starts unchecked.
6. The code lasts one minute, works once, and is bound to the client, the redirect URI, the PKCE challenge and the `resource`.
7. Access tokens are opaque, last one hour and are stored hashed, like the personal ones, with the `resource` they were issued for. `/mcp` rejects any other audience. Refresh tokens rotate, and reusing an old one revokes the whole family.
8. Calling `add_note` without `write` answers 403 with `insufficient_scope` and `scope="read write"`, so the client can ask the person for more.

Opaque tokens instead of JWT because both roles live in one process with one database: a lookup is cheap and revoking works at once. The consent page and the token family are the parts that need the most tests. An audited library is preferable to writing the authorization server by hand.
