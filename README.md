# MCP server that gives Claude, Codex and Cursor your real API endpoints and schemas from an OpenAPI or Swagger spec.

Give Claude, Codex, Cursor or any other MCP client a proper look at your API.

Point it at a Swagger or OpenAPI spec (file or URL) and your AI assistant can find the right endpoint, read its parameters and schemas, and stop guessing field names. Works with Swagger 2.0 and OpenAPI 3.x, JSON or YAML.

## Why I built this

Most of my coding happens with Claude Code and Codex now. The thing that kept slowing me down was APIs: I'd paste half a Swagger file into the chat, the model would miss a nested schema, and we'd go back and forth. Big specs don't fit in context anyway.

So instead of pasting, the assistant asks for exactly what it needs: an overview first, then a search, then the one endpoint it cares about, with `$ref`s already resolved.

## Tools

| Tool | What it does |
|---|---|
| `api_overview` | Title, version, base URL, auth schemes, tags with endpoint counts. The place to start. |
| `list_endpoints` | All endpoints, or just one tag or HTTP method. |
| `search_endpoints` | Keyword search across paths, operationIds, summaries, descriptions, tags and parameter names. |
| `get_endpoint` | One endpoint in full: parameters, request body, responses, auth. Schemas resolved. |
| `get_schema` | One named model, resolved. |
| `reload_spec` | Load the spec again after the API changes. |
| `call_endpoint` | Make a real request. Off by default, and GET only unless you allow writes. |

Self-referencing schemas (a `Product` with `related: Product[]`) stop at a depth limit instead of looping, and leave a note pointing to `get_schema`.

## Setup

Needs Node 18 or newer.

```bash
git clone https://github.com/chiragmsc/openapi-context-mcp.git
cd openapi-context-mcp
npm install
```

### Claude Code

```bash
claude mcp add my-api -- node /path/to/openapi-context-mcp/src/index.js https://api.example.com/openapi.json
```

### Codex

In `~/.codex/config.toml`:

```toml
[mcp_servers.my-api]
command = "node"
args = ["/path/to/openapi-context-mcp/src/index.js", "/path/to/openapi.yaml"]
```

### Claude Desktop, Cursor and others

```json
{
  "mcpServers": {
    "my-api": {
      "command": "node",
      "args": ["/path/to/openapi-context-mcp/src/index.js", "https://api.example.com/swagger.json"],
      "env": { "API_TOKEN": "..." }
    }
  }
}
```

You can run one server per API and give each its own name.

## Settings

All optional, set as environment variables.

| Variable | Use |
|---|---|
| `OPENAPI_SPEC` | Spec path or URL, if you don't pass it as an argument. |
| `API_TOKEN` | Sent as `Authorization: Bearer ...` when fetching the spec and calling the API. |
| `API_HEADERS` | Any headers as JSON, e.g. `{"X-API-Key":"..."}`. |
| `BASE_URL` | Where requests go, if the spec's server URL is wrong or missing (staging, local). |
| `ALLOW_CALLS` | `true` adds the `call_endpoint` tool. GET requests only. |
| `ALLOW_WRITES` | `true` also allows POST, PUT, PATCH and DELETE. Think twice before pointing this at production. |

## Try it

Two small example specs are in `examples/`:

```bash
npm test
```

starts the server against both and checks every tool.

Then ask your assistant things like:

- "Which endpoint do I use to refund part of an order, and what does it need?"
- "Write a TypeScript client for the orders endpoints."
- "What's the shape of an Order, including its items?"

## Limits

- Only local `$ref`s (`#/...`) are followed. Refs to other files are left as they are.
- Search is plain keyword matching, which works well for most specs but isn't semantic.

## Licence

MIT
