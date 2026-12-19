/** Fail the test with a clear message instead of using a non-null assertion. */
export function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Expected fixture value')
  return value
}
