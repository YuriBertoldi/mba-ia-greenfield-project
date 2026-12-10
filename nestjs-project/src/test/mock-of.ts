/**
 * Typed jest mock of a class/interface where every member is a `jest.Mock`.
 * Unlike `jest.Mocked<T>`, members are plain properties (not method
 * signatures), so passing them to `expect()` does not trip
 * `@typescript-eslint/unbound-method`.
 */
export type MockOf<T> = Record<keyof T, jest.Mock>;
