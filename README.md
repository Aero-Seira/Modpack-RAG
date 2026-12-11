[English](README.md) | [简体中文](README.zh-CN.md)

# Modpack-RAG

Modpack-RAG exports a running Minecraft modpack to an immutable SQLite snapshot. Use the CLI, Agent Skill or MCP server offline to inspect loaded recipes, trace item sources, uses and dependencies, and compare snapshots.

| Component | Requirements |
|---|---|
| In-game collector | Minecraft 1.21.1, NeoForge, Java 21 |
| CLI and MCP server | Node.js ≥ 24.0.0 with built-in `node:sqlite`, no runtime npm dependencies |
| Build from source | JDK 21 and pnpm ≥ 9.0.0 in addition to Node.js |

## Quick start

1. Unpack the release archive or follow the [source build instructions](docs/operations.md).
2. Copy `exporter/build/libs/modpack-rag-exporter-1.3.0.jar` into the instance's `mods/` directory. Load a world and run `/modpack_rag dump` with permission level 2.
3. From the modpack directory, bind the published snapshot and query it. Replace `<tool-dir>` with the tool installation path.

   ```sh
   node "<tool-dir>/tools/scripts/agent-query.mjs" use --snapshot modpack-rag/latest.json
   node "<tool-dir>/tools/scripts/agent-query.mjs" find --kind item --id minecraft:iron_ingot
   node "<tool-dir>/tools/scripts/agent-query.mjs" sources --id minecraft:iron_ingot
   ```

4. To use the Agent Skill, run `node scripts/install-agent-skill.mjs` from the tool directory. In a new agent session, use `$modpack-rag-query` from the modpack workspace.

- After a new export, run `use` again to switch to that snapshot.
- Single-player exports include default and effective translations. For a dedicated server, copy the snapshot to a client with the mod installed and run `/modpack_rag_language <absolute-path-to-snapshot.sqlite>`.

## MCP Server

Add this stdio server to your MCP client's configuration. Replace both placeholders with absolute paths.

```json
{
  "mcpServers": {
    "modpack-rag": {
      "command": "node",
      "args": ["<tool-dir>/tools/scripts/mcp-server.mjs", "--workspace", "<modpack-dir>"]
    }
  }
}
```

Call `modpack_overview` to check the workspace snapshot. After a new export, call `modpack_bind_snapshot` with `snapshot` set to the absolute path of `modpack-rag/latest.json`. [MCP tools and arguments](docs/query-contract.md#mcp-server)

## Common commands

All item, recipe, loot, Data Map and world generation queries work offline, including relationship queries. Append a command to `node "<tool-dir>/tools/scripts/agent-query.mjs"`.

| Task | Command |
|---|---|
| Inspect a rule or item | `show --kind recipe --id <recipe-id>`, `inspect --id <item-id>` |
| Read sources and uses | `sources --id <item-id>`, `uses --id <item-id>` |
| Browse Data Maps or world generation | `find --kind data_map`, `find --kind biome` |
| Find related items by name | `similar --text "applesauce in different forms" --profile name` |
| Trace dependencies | `tree --id <item-id> --direction upstream` |
| Find downstream paths between items | `path --from <item-id> --to <target-id>` |
| List alternatives for a recipe slot | `substitutes --recipe <recipe-id> --slot 0` |
| Run all six snapshot checks | `audit` |
| Compare items or find duplicate candidates | `compare --id <id1>,<id2>`, `duplicates --mod <mod-id>` |
| Compare snapshots | `diff --before <A> --after <B> --detail summary` |
| Run multiple queries | `batch --input <request.json>` |

## Optional semantic recall

For searches across names and languages, choose one provider and set its credential (`OPENAI_API_KEY` or `DASHSCOPE_API_KEY`). From the tool directory, run one of these commands.

```sh
node tools/semantic/setup-api.mjs --provider openai --output .modpack-rag/semantic.json
node tools/semantic/setup-api.mjs --provider dashscope --output .modpack-rag/semantic.json
```

OpenAI-compatible services can use a separate reranker. DashScope enables reranking by default. Use `--no-rerank` for embeddings only. [API configuration](tools/semantic/README.md)

## Documentation

| Guide | Contents |
|---|---|
| [Operations](docs/operations.md) | Build, install, capture and query |
| [Snapshot contract](docs/snapshot-contract.md) and [query contract](docs/query-contract.md) | Data model, evidence and CLI/MCP results |
| [Design](docs/design.md) and [handoff](docs/HANDOFF.md) | Implementation, verification and limits |
| [Acceptance](docs/acceptance.md) and [content validation](docs/agent-validation.md) | Test suites and modpack investigations |

## License

Modpack-RAG is licensed under GPL-3.0-only. The Gradle Wrapper is distributed under Apache-2.0. [Project license](LICENSE) · [Exporter notices](exporter/NOTICES.md)
