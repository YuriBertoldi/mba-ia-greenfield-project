/**
 * supertest types `response.body` as `any`. This helper gives the body an
 * explicit shape at the assertion site so e2e specs stay type-safe.
 */
export function responseBody<T = Record<string, unknown>>(response: {
  body: unknown;
}): T {
  return response.body as T;
}
