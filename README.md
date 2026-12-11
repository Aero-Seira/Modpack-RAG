[English](README.md) | [简体中文](README.zh-CN.md)

# Modpack-RAG

Modpack-RAG collects a running Minecraft modpack into an immutable SQLite snapshot. Its offline CLI and Agent Skill let players, pack authors and AI agents inspect the recipes that actually loaded, trace an item's sources and uses, and audit changes between exports.

| Component | Requirements |
|---|---|
| In-game collector | Minecraft 1.21.1, NeoForge, Java 21 |
| Offline query CLI | Node.js ≥ 24.0.0 with built-in `node:sqlite`. Zero runtime npm dependencies. |
| Build from source | JDK 21 and pnpm ≥ 9.0.0 in addition to Node.js |

## Zero-API offline mode

An unpacked release and a snapshot are enough to query items, recipes, loot, Data Maps and world generation. Trace dependencies with `tree`, compare items or snapshots, and run batch investigations without an API key or service charges. By default, `similar` uses local lexical matches when unconfigured and also uses structural evidence for item-ID queries.

## Optional semantic recall

For searches across names and languages, choose one provider and set its credential (`OPENAI_API_KEY` or `DASHSCOPE_API_KEY`). From the tool directory, run one of these commands.

```sh
node tools/semantic/setup-api.mjs --provider openai --output .modpack-rag/semantic.json
node tools/semantic/setup-api.mjs --provider dashscope --output .modpack-rag/semantic.json
```

OpenAI-compatible services support embeddings and an optional reranking endpoint. DashScope configures both by default. Add `--no-rerank` for embeddings only. The CLI batches requests, caches results locally and reports usage and estimated cost when pricing is configured. [API configuration](tools/semantic/README.md)

## Quick start

1. Unpack the release archive or follow the [source build instructions](docs/operations.md).
2. Copy `exporter/build/libs/modpack-rag-exporter-1.2.0.jar` into the instance's `mods/` directory. Load a world and run `/modpack_rag dump` with permission level 2.
3. From the modpack directory, bind the published snapshot and query it. Replace `<tool-dir>` with the tool installation path.

   ```text
   node <tool-dir>/tools/scripts/agent-query.mjs use --snapshot modpack-rag/latest.json
   node <tool-dir>/tools/scripts/agent-query.mjs find --kind item --id minecraft:iron_ingot
   node <tool-dir>/tools/scripts/agent-query.mjs sources --id minecraft:iron_ingot
   ```

4. To use the Agent Skill, run `node scripts/install-agent-skill.mjs` from the tool directory. In a new agent session, use `$modpack-rag-query` from the modpack workspace.

The binding pins a specific snapshot. Run `use` again after a new export. Single-player exports include default and effective translations. For a dedicated server snapshot, copy it to a client with the mod and run `/modpack_rag_language <absolute snapshot.sqlite path>` to add translations.

## Common commands

Append a command to `node <tool-dir>/tools/scripts/agent-query.mjs`.

| Task | Command |
|---|---|
| Inspect a rule or item | `show --kind recipe --id <recipe-id>`, `inspect --id <item-id>` |
| Read sources and uses | `sources --id <item-id>`, `uses --id <item-id>` |
| Browse Data Maps or world generation | `find --kind data_map`, `find --kind biome` |
| Find related items by name | `similar --text "applesauce in different forms" --profile name` |
| Trace dependencies | `tree --id <item-id> --direction upstream` |
| Compare items or find duplicate candidates | `compare --id <id1>,<id2>`, `duplicates --mod <mod-id>` |
| Compare snapshots | `diff --before <A> --after <B> --detail summary` |
| Run multiple queries | `batch --input <request.json>` |

## Documentation

| Guide | Contents |
|---|---|
| [Operations](docs/operations.md) | Build, install, capture and query |
| [Snapshot contract](docs/snapshot-contract.md) and [query contract](docs/query-contract.md) | Data model, evidence and CLI results |
| [Design](docs/design.md) and [handoff](docs/HANDOFF.md) | Implementation, verification and limits |
| [Acceptance](docs/acceptance.md) and [content validation](docs/agent-validation.md) | Test suites and modpack investigations |

## License

Modpack-RAG is licensed under GPL-3.0-only. The Gradle Wrapper is distributed under Apache-2.0. [Project license](LICENSE) · [Exporter notices](exporter/NOTICES.md)
