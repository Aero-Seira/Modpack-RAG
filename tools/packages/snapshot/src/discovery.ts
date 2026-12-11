import { Query, Options, numeric } from "./query";
import { canonical, hash, QueryError } from "./common";
import { features, compareFeatures, meaningfulComponents, FEATURE_VERSION, ItemFeature } from "./features";
import { semanticConfig, SemanticIndex, cosine, apiCandidateCount } from "./semantic";

function tokens(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase().replaceAll(/[:_\/]/g, " ");
  const words = [...new Intl.Segmenter("zh", { granularity: "word" }).segment(normalized)]
    .filter(s => s.isWordLike).map(s => s.segment);
  for (const match of normalized.matchAll(/[\p{Script=Han}]+/gu)) {
    const chars = Array.from(match[0]);
    for (let i = 0; i < chars.length - 1; i++) words.push(chars[i] + chars[i + 1]);
  }
  return words;
}
function filterItems(query: Query, options: Options, all: Map<string, ItemFeature>): ItemFeature[] {
  if (options.kind && options.kind !== "item") throw new QueryError("INVALID_ARGUMENT", "Discovery currently supports --kind item");
  const filter: Options = { ...options, kind: "item" };
  delete filter.id; delete filter.text;
  return query.filtered(filter).map(o => all.get(o.id)!);
}

export function compactComparison(pair: any, full = false): any {
  if (full) return pair;
  return { ...pair,
    shared_slot_count: pair.shared_slots.length,
    shared_slots: pair.shared_slots.slice(0, 5),
    shared_slots_preview_truncated: pair.shared_slots.length > 5,
    conditional_shared_slot_count: pair.conditional_shared_slots.length,
    conditional_shared_slots: pair.conditional_shared_slots.slice(0, 5),
    conditional_shared_slots_preview_truncated: pair.conditional_shared_slots.length > 5,
    shared_recipes: pair.shared_recipes.slice(0, 5),
    shared_recipes_preview_truncated: pair.shared_recipes.length > 5,
    exclusive_uses: pair.exclusive_uses.map((u: any) => ({ ref: u.ref, count: u.rules.length,
      rules: u.rules.slice(0, 5), preview_truncated: u.rules.length > 5 })),
    property_difference_count: pair.property_differences.length,
    property_differences: pair.property_differences.slice(0, 10),
    property_differences_preview_truncated: pair.property_differences.length > 10,
    details_query: { command: "compare", options: { id: pair.refs.map((r: any) => r.id).join(","), detail: "full" } },
  };
}

export function discover(query: Query, options: Options, command: "similar" | "duplicates" | "semantic-index"): any {
  const profile = options.profile ?? "balanced";
  if (!["balanced", "name", "function", "properties"].includes(profile))
    throw new QueryError("INVALID_ARGUMENT", "--profile must be balanced, name, function or properties");
  const retrieval = options.retrieval ?? "auto";
  if (!["auto", "hybrid", "lexical", "structural"].includes(retrieval))
    throw new QueryError("INVALID_ARGUMENT", "--retrieval must be auto, hybrid, lexical or structural");
  if (command === "similar" && (!!options.id === !!options.text))
    throw new QueryError("INVALID_ARGUMENT", "similar requires exactly one of --id or --text");
  if (command === "duplicates" && options.id)
    throw new QueryError("INVALID_ARGUMENT", "duplicates accepts scope filters; use similar for one ID");
  if (retrieval === "structural" && command === "similar" && !options.id)
    throw new QueryError("INVALID_ARGUMENT", "Structural similarity requires --id");
  const config = command !== "duplicates" && (["auto", "hybrid"].includes(retrieval) || command === "semantic-index") ? semanticConfig(options) : null;
  const fallback = command === "similar" && retrieval === "auto" && !config;
  const setupHint = "Run node tools/semantic/setup-api.mjs --provider openai --output .modpack-rag/semantic.json (or choose --provider dashscope)";
  if (!config && (command === "semantic-index" || command === "similar" && retrieval === "hybrid"))
    throw new QueryError("SEMANTIC_UNAVAILABLE", setupHint);
  const all = features(query), pool = filterItems(query, options, all);
  const target = options.id ? all.get(options.id) : undefined;
  if (options.id && !target) throw new QueryError("INVALID_ARGUMENT", "Item not found: " + options.id);
  const maxCandidates = numeric(options, "candidate-limit", 200, 1, 10000);
  const selectedDocuments = (item: ItemFeature) => item.documents.filter(d => profile === "balanced" ||
    (profile === "name" ? d.view.startsWith("name:") || d.view === "identity" : d.view === profile || profile === "function" && ["sources", "uses"].includes(d.view)));
  const documentItems = target && !pool.includes(target) ? [...pool, target] : pool;
  const documents = documentItems.flatMap(item => selectedDocuments(item).map(d => ({ ...d, id: item.ref.id })));
  const semantic = config ? new SemanticIndex(query, config.config, options) : null;
  const vectors = semantic?.embed(documents.map(d => d.text), "document");
  const vectorMap = new Map<string, { view: string; vector: number[] }[]>();
  for (let i = 0; i < documents.length; i++) {
    if (!vectors) break;
    const list = vectorMap.get(documents[i].id) ?? [];
    list.push({ view: documents[i].view, vector: vectors[i] }); vectorMap.set(documents[i].id, list);
  }
  const corpus = pool.map(item => ({ item, terms: tokens(selectedDocuments(item).map(d => d.text).join(" ")) }));
  const frequencies = new Map<string, number>();
  for (const row of corpus) for (const term of new Set(row.terms)) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  const averageLength = corpus.reduce((n, row) => n + row.terms.length, 0) / Math.max(corpus.length, 1);
  const tagFrequency = new Map<string, number>();
  for (const item of pool) for (const tag of item.tags) tagFrequency.set(tag, (tagFrequency.get(tag) ?? 0) + 1);
  const textVector = semantic && options.text ? semantic.embed([options.text], "query")[0] : null;
  let rankingLimited = false;
  const rank = (seed?: ItemFeature) => {
    const words = new Set(tokens(options.text ?? selectedDocuments(seed!).map(d => d.text).join(" ")));
    const queryVectors = textVector ? [{ view: "query", vector: textVector }] : vectorMap.get(seed?.ref.id ?? "") ?? [];
    const candidates = corpus.filter(row => row.item !== seed).map(({ item, terms }) => {
      let lexical = 0;
      if (retrieval !== "structural") for (const word of words) {
        const tf = terms.filter(t => t === word).length;
        if (tf) lexical += Math.log(1 + (pool.length - (frequencies.get(word) ?? 0) + 0.5) / ((frequencies.get(word) ?? 0) + 0.5)) *
          tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * terms.length / Math.max(averageLength, 1)));
      }
      let vector: number | null = null, name_vector: number | null = null, vectorView: string | null = null;
      for (const q of queryVectors) for (const v of vectorMap.get(item.ref.id) ?? []) {
        const similarity = cosine(q.vector, v.vector);
        if (vector === null || similarity > vector) { vector = similarity; vectorView = v.view; }
        if (v.view.startsWith("name:") || v.view === "identity") name_vector = Math.max(name_vector ?? -1, similarity);
      }
      const pair = seed ? compareFeatures(seed, item) : null;
      let structure = 0;
      if (pair && retrieval !== "lexical") {
        const union = new Set([...seed!.tags, ...item.tags]);
        const weight = (t: string) => Math.log(1 + pool.length / (tagFrequency.get(t) ?? 1));
        const denominator = [...union].reduce((n, t) => n + weight(t), 0);
        const tags = pair.shared_tags.reduce((n: number, t: string) => n + weight(t), 0) / Math.max(denominator, 1);
        structure = pair.slot_overlap * 3 + tags;
      }
      return { item, lexical, vector, name_vector, vectorView, structure, pair, score: 0, rerank_components: null as any,
        exact_name: !!options.text && [item.ref.id, ...item.names.map(n => n.text)].some(value =>
          value.normalize("NFKC").trim().toLowerCase() === options.text!.normalize("NFKC").trim().toLowerCase()),
        channels: [] as { channel: string; rank: number; score: number }[] };
    });
    for (const channel of ["lexical", "vector", "name_vector", "structure"] as const) {
      const ranked = candidates.filter(c => c[channel] !== null && c[channel]! > 0)
        .sort((a, b) => b[channel]! - a[channel]! || a.item.ref.id.localeCompare(b.item.ref.id, "en"));
      if (ranked.length > maxCandidates) rankingLimited = true;
      for (let i = 0; i < Math.min(maxCandidates, ranked.length); i++) {
        const row = ranked[i];
        const weight = channel === "structure" && profile !== "name" ? 2 : 1;
        row.score += weight / (60 + i + 1);
        row.channels.push({ channel, rank: i + 1, score: row[channel]! });
      }
    }
    for (const row of candidates) if (row.exact_name)
      row.channels.push({ channel: "identity", rank: 1, score: 1 });
    return candidates.filter(c => c.channels.length).sort((a, b) => b.score - a.score || a.item.ref.id.localeCompare(b.item.ref.id, "en"));
  };
  let results: any[] = [], candidateTruncated = false, rerankOmitted = 0, rerankCandidates = 0;
  if (command === "similar") {
    const ranked = rank(target);
    const rerank = semantic?.rerankerIdentity && options.text;
    if (rerank) {
      // Preserve exact identities when selecting a service-bounded cohort from fused candidates.
      ranked.sort((a, b) => Number(b.exact_name) - Number(a.exact_name) || b.score - a.score || a.item.ref.id.localeCompare(b.item.ref.id, "en"));
      const recipeTypes = new Map<string, string>(query.snapshot.db.prepare("SELECT id,runtime_type,serializer FROM recipes").all()
        .map((r: any) => [r.id, [r.runtime_type, r.serializer].filter(Boolean).join(" / ")]));
      const contexts = ranked.map(row => {
        const docs = selectedDocuments(row.item), values = vectorMap.get(row.item.ref.id)!;
        const passages = docs.map((d, i) => ({ ...d, score: cosine(textVector!, values[i].vector) }))
          .filter(d => !d.view.startsWith("name:") && d.view !== "identity" && d.view !== "function")
          .sort((a, b) => b.score - a.score).slice(0, 3);
        return ["Candidate item identity: " + row.item.ref.id, "Names: " + [...new Set(row.item.names.map(n => n.text))].join(" / "),
          "Tags: " + row.item.tags.join(", "),
          ...selectedDocuments(row.item).filter(d => d.view === "properties").map(d => d.text),
          "Production processes: " + [...new Set(row.item.sources.map(e => recipeTypes.get(e.source.id)).filter(Boolean))].join(", "),
          ...passages.map(d => d.text)].join(". ");
      });
      {
        const count = apiCandidateCount(contexts, config!.config.reranker);
        rerankOmitted = ranked.length - count;
        ranked.splice(count); contexts.splice(count);
      }
      rerankCandidates = ranked.length;
      const scores = semantic!.rerank(options.text!, contexts);
      for (let i = 0; i < ranked.length; i++) {
        ranked[i].score = scores[i];
        ranked[i].rerank_components = { identity: null, context: scores[i] };
      }
      ranked.sort((a, b) => b.score - a.score || a.item.ref.id.localeCompare(b.item.ref.id, "en"));
    }
    // An exact ID or alias remains the strongest identity lookup, including resource-pack aliases.
    ranked.sort((a, b) => Number(b.exact_name) - Number(a.exact_name) || b.score - a.score || a.item.ref.id.localeCompare(b.item.ref.id, "en"));
    candidateTruncated = rankingLimited || ranked.length > maxCandidates || rerankOmitted > 0;
    results = ranked.slice(0, maxCandidates).map(row => ({
      ref: row.item.ref, display_name: query.name(row.item.object, options.lang, options["name-view"]), names: row.item.names.map(n => ({ text: n.text, view: n.view, language: n.language, source: n.source ?? null })),
      score: row.score, score_kind: rerank ? "api_relevance" : "reciprocal_rank_fusion", matches: row.channels,
      rerank_components: row.rerank_components,
      exact_name_match: row.exact_name,
      vector_view: row.vectorView,
      comparison: row.pair ? compactComparison(row.pair, options.detail === "full") : null,
      inspect_query: { command: "inspect", options: { id: row.item.ref.id } },
    }));
  } else if (command === "duplicates") {
    if (retrieval === "hybrid") throw new QueryError("INVALID_ARGUMENT", "duplicates uses exact slot/component buckets; hybrid similarity is available through similar");
    const buckets = new Map<string, ItemFeature[]>();
    const addBucket = (id: string, item: ItemFeature) => {
      const list = buckets.get(id) ?? []; list.push(item); buckets.set(id, list);
    };
    const meaningful = (item: ItemFeature) => Object.keys(meaningfulComponents(item.components)).length > 0;
    for (const item of pool) {
      for (const slot of item.slots.keys()) addBucket("slot:" + slot, item);
      if (meaningful(item)) addBucket("properties:" + hash(canonical(item.components)), item);
    }
    const pairs = new Map<string, any>();
    const maxPairs = numeric(options, "max-pairs", 10000, 1, 1000000);
    // Spend a bounded pair budget on verified shared slots before property-only candidates.
    outer: for (const [, members] of [...buckets].sort(([a], [b]) =>
      Number(b.startsWith("slot:")) - Number(a.startsWith("slot:")) || a.localeCompare(b, "en"))) {
      for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
        const refs = [members[i].ref.id, members[j].ref.id].sort(), id = canonical(refs);
        if (pairs.has(id)) continue;
        if (pairs.size >= maxPairs) { candidateTruncated = true; break outer; }
        const pair = compareFeatures(all.get(refs[0])!, all.get(refs[1])!);
        const reasons = [];
        if (pair.shared_slots.length) reasons.push("shared_input_slots");
        if (meaningful(members[i]) && canonical(members[i].components) === canonical(members[j].components)) reasons.push("matching_default_components");
        pairs.set(id, { refs: pair.refs, reasons, score: pair.slot_overlap,
          classification: "review_pair", comparison: compactComparison(pair, options.detail === "full") });
      }
    }
    results = [...pairs.values()].sort((a, b) => b.score - a.score || canonical(a.refs).localeCompare(canonical(b.refs), "en"));
  } else results = [{ items: pool.length, documents: documents.length, generated: semantic!.generated, reused: semantic!.reused }];
  const metadata = {
    ...(command === "similar" ? {
      retrieval_requested: retrieval,
      retrieval_used: semantic ? "hybrid" : fallback ? target ? "lexical+structural" : "lexical" : retrieval,
      semantic_fallback: fallback,
      ...(fallback ? { setup_hint: setupHint } : {}),
      rerank_status: !semantic?.rerankerIdentity ? "not_configured" : options.text ? "applied" : "not_requested",
    } : {}),
    feature_version: FEATURE_VERSION, profile, pool_size: pool.length, candidate_limit: maxCandidates,
    candidate_pool_truncated: candidateTruncated,
    channels: command === "duplicates" ? ["slot_buckets", "component_fingerprints"] : [retrieval !== "structural" ? "lexical" : null, semantic ? "vector" : null, semantic ? "name_vector" : null,
      retrieval !== "lexical" && target ? "structure" : null].filter(Boolean),
    model: config ? { id: config.config.model_id, revision: config.config.revision, identity: semantic!.identity, dimensions: config.config.dimensions,
      backend: semantic!.embeddingBackend, revision_kind: "cache_epoch_with_space_anchors" } : null,
    reranker: semantic?.rerankerIdentity ? { id: config!.config.reranker.model_id, revision: config!.config.reranker.revision,
      backend: semantic.rerankerBackend, revision_kind: "cache_epoch",
      identity: semantic.rerankerIdentity, context: "identity_and_three_vector_selected_passages",
      selected_candidates: rerankCandidates, omitted_candidates: rerankOmitted,
      weights: { identity: 0, context: 1 } } : null,
    ranking: semantic?.rerankerIdentity && options.text ? "api_rerank_after_fusion" : "reciprocal_rank_fusion_with_slot_and_tag_evidence",
    identity_priority: "exact_id_or_name_first",
  };
  return { results, extra: { discovery: metadata, result_identity: hash(canonical({ results, metadata })),
    ...(semantic ? { inference: { embedding: semantic.embeddingRun, ...(semantic.rerankRun ? { rerank: semantic.rerankRun } : {}) } } : {}),
    ...(candidateTruncated ? { execution: { finished: true, truncated: true, limits: [
      ...(command === "duplicates" ? ["max_pairs"] : rankingLimited || !rerankOmitted ? ["candidate_limit"] : []),
      ...(rerankOmitted ? ["api_passage_limit"] : [])],
      stops: [{ reason: "candidate_pool", next_action: command === "duplicates" ? "Increase --max-pairs or narrow filters" : rerankOmitted ? "Narrow filters to focus the service-bounded candidate cohort" : "Increase --candidate-limit or narrow filters" }] } } : {}),
  } };
}
