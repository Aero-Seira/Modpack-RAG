import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Ref } from "./types";
export const FORMAT = "modpack-rag.snapshot";
export const ADAPTER_VERSION = "1.7.0";
export const INDEX_VERSION = "6";
export class QueryError extends Error {
  constructor(
    public code: string,
    message: string,
    public inference?: any,
  ) {
    super(message);
  }
}
export function canonical(value: any): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object")
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(value[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(value) ?? "null";
}
export function hash(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
export function fileHash(file: string): string {
  return hash(readFileSync(file));
}
export function key(ref: Ref): string {
  return canonical(ref);
}
export function parseJson(body: string | null): any {
  return body === null ? null : JSON.parse(body);
}
export function pointer(value: any, ptr: string): any {
  if (ptr === "") return value;
  if (!ptr.startsWith("/"))
    throw new QueryError(
      "INVALID_ARGUMENT",
      "JSON Pointer must be empty or start with /",
    );
  for (const part of ptr
    .slice(1)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))) {
    if (
      value === null ||
      typeof value !== "object" ||
      !Object.prototype.hasOwnProperty.call(value, part)
    )
      throw new QueryError("FIELD_NOT_FOUND", `No value at ${ptr}`);
    value = value[part];
  }
  return value;
}
export function escapePointer(part: string): string {
  return part.replace(/~/g, "~0").replace(/\//g, "~1");
}
