import { QueryError } from "./common";

export type NameView = "default" | "effective";

export function validateSupplement(value: any, sha256: string): void {
  if (!value || !["modpack-rag.supplement", "modpack-data.supplement"].includes(value.format) ||
      ![1, 2].includes(value.version) || value.snapshot_sha256 !== sha256)
    throw new QueryError("INVALID_SUPPLEMENT", "Supplement format/version or snapshot identity mismatch");
  const maps = value.version === 1 ? [value.translations] :
    [value.translations?.default, value.translations?.effective];
  for (const map of maps) {
    if (!map || typeof map !== "object" || Array.isArray(map))
      throw new QueryError("INVALID_SUPPLEMENT", "Missing translation view");
    for (const entries of Object.values(map) as any[]) {
      if (!entries || typeof entries !== "object" || Array.isArray(entries))
        throw new QueryError("INVALID_SUPPLEMENT", "Invalid language map");
      for (const entry of Object.values(entries) as any[])
        if (value.version === 1 ? typeof entry !== "string" :
            !entry || typeof entry.text !== "string" ||
            !(entry.language === null || typeof entry.language === "string"))
          throw new QueryError("INVALID_SUPPLEMENT", "Invalid translation entry");
    }
  }
}

export function nameVariants(supplement: any, translationKey: string | null): any[] {
  if (!supplement || !translationKey) return [];
  const result: any[] = [];
  for (const view of ["effective", "default"] as NameView[]) {
    if (supplement.version === 1 && view === "default") continue;
    const maps = supplement.version === 1 ? supplement.translations : supplement.translations[view];
    for (const language of Object.keys(maps).sort()) {
      const entry = maps[language]?.[translationKey];
      if (entry === undefined) continue;
      result.push({
        ...(typeof entry === "string" ? { text: entry, language, resolved_language: null, fallback: null, provenance: "legacy_unrecorded" } : entry),
        view, requested_language: language, translation_key: translationKey,
      });
    }
  }
  return result;
}

export function displayName(supplement: any, object: any, lang?: string, view: string = "effective"): any {
  if (!["default", "effective"].includes(view))
    throw new QueryError("INVALID_ARGUMENT", "--name-view must be default or effective");
  const requested = lang ?? supplement?.context?.language ?? "zh_cn";
  const variants = nameVariants(supplement, object.translation_key).filter(n => n.view === view);
  const found = variants.find(n => n.requested_language === requested) ??
    variants.find(n => n.requested_language === "en_us");
  return {
    ...(found ?? { text: object.id, language: null, view, provenance: "id_fallback" }),
    requested_language: requested,
    fallback: !found || found.requested_language !== requested ? true : found.fallback,
    available: !!found,
    resource_digest_status: supplement?.context?.resource_body_sha256 ? "known" : "unknown",
  };
}
