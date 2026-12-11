import type { Response, ResultSummary } from "./types";
export function summarize(
  response: Response,
  scope: ResultSummary["scope"] = "response",
  offset = 0,
): ResultSummary {
  return {
    scope,
    result_status: response.error
      ? "error"
      : response.execution.truncated
        ? "truncated"
        : offset
          ? "page"
          : "complete",
    matched: response.pagination.matched,
    returned: response.pagination.returned,
    offset,
    semantic_status: response.coverage.status,
    current_game_state: response.snapshot?.current_game_state ?? null,
    next_action:
      response.execution.next_action ??
      (response.pagination.next_cursor
        ? "Continue with --cursor, or use --export <new-file>"
        : response.execution.truncated
          ? "Review execution.stops and adjust the relevant traversal budget"
          : offset
            ? "Combine with prior pages, or use --export <new-file> for the full result"
            : null),
  };
}
