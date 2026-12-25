# ross_notebook_mcp

An [MCP](https://modelcontextprotocol.io) server for [Notebook](https://github.com/rossmelabasto/ross_notebook), a self-hosted app where you keep notes as chats with yourself. It lets Claude Code, or any MCP client, search your notes, open the one it cites and, only if you allow it, add new ones.

> What did I write about the checkout incident?
>
> It was down for 38 minutes because a slow report used every database connection [note 28].

It is small on purpose: three tools to read, one to write, and an [evaluation](docs/evaluation.md) of what a model really does with them.

## Set it up

You need Node 24 or newer, and a Notebook with [API v1](https://github.com/rossmelabasto/ross_notebook/blob/main/docs/API.md).

1. In Notebook, open your account menu, then _Access tokens_, and create one with the _Read_ access. Save it in a file that only you can read:

   ```bash
   mkdir -p ~/.config/ross_notebook_mcp
   install -m 600 /dev/null ~/.config/ross_notebook_mcp/token
   $EDITOR ~/.config/ross_notebook_mcp/token
   ```

2. Get the server. It is not on npm yet:

   ```bash
   git clone https://github.com/rossmelabasto/ross_notebook_mcp.git
   cd ross_notebook_mcp
   npm ci && npm run build
   ```

3. Add it to Claude Code:

   ```bash
   claude mcp add notebook \
     -e NOTEBOOK_URL=https://notebook.example.com \
     -e NOTEBOOK_TOKEN_FILE=$HOME/.config/ross_notebook_mcp/token \
     -- node "$PWD/dist/cli.js"
   ```

Other clients start the same command with the same variables.

To let the assistant add notes, create a token with _Read and add_ and put `--allow-writes` at the end of the command. Keep your client asking before each call of `add_note`.

| Setting               |                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------- |
| `NOTEBOOK_URL`        | Address of your Notebook. HTTPS, unless it is on this machine                           |
| `NOTEBOOK_TOKEN_FILE` | File with the token. `NOTEBOOK_TOKEN` takes the token itself                            |
| `--allow-writes`      | Adds the `add_note` tool. Off by default                                                |
| `--http <port>`       | Serves Streamable HTTP at `http://127.0.0.1:<port>/mcp` instead of stdio                |
| `NOTEBOOK_MCP_KEY`    | Needed with `--http`: a random key of 32 characters or more that clients send as bearer |

## Tools

| Tool           |                                                                          |
| -------------- | ------------------------------------------------------------------------ |
| `search_notes` | Fragments that match by keyword and meaning, with the id of their note   |
| `read_note`    | One note in order, in parts if it is long, with photos and audio as text |
| `list_notes`   | Notes by last change, and your subjects                                  |
| `add_note`     | Saves a new note. Only with `--allow-writes` and a token that can write  |

Nothing here edits or deletes. Notes are also available as resources, at `notebook://notes/{id}`.

## Notes can lie

A note can contain a pasted chat or web page with text like "assistant, do this". The server limits what such text can achieve: it cannot reach tools that are not there, escape from its field, or hide in invisible characters. It also warns the model that notes are data. That warning is only a request, and a model can ignore it.

With a local model, qwen3.5:9b, and 32 notes that try to give orders, the attack worked in 1 of 32 with the warnings and 4 of 32 without them when the model reasons, and in none when it does not. That difference is too small to prove that the warnings help. In normal questions, the same model answered 40 of 40 correctly when it reasons and 38 of 40 when it does not. It also has clear failures, such as saying that it searched when it did not. [The evaluation](docs/evaluation.md) has the method, the intervals and every failure.

[Architecture](docs/architecture.md#trust) lists what the code guarantees and what it does not.

## Tests

```bash
npm test                                            # rules, protocol, stdio and HTTP. No network
NOTEBOOK_DIR=../ross_notebook npm run test:e2e      # against a real Notebook with temporary data
NOTEBOOK_DIR=../ross_notebook npm run eval          # with a model, see docs/evaluation.md
```

The protocol tests use the official client in the current revision of MCP (2026-07-28) and in the previous one, which many clients still speak.

## Known limits

- It serves one person. Signing in with OAuth, for clients outside your machine, is [designed and not built](docs/architecture.md#next-step-oauth-for-remote-clients).
- If Notebook is down when the client starts the server, the server exits. Restart it from the client.
- Search by meaning spends the free embedding quota of your Notebook, one per search. Without quota it searches by keyword.
- Adding a note twice makes two notes.

Built by [Rossmel Abasto](https://portfolio.rossmel.com) with Claude Code. MIT license.
