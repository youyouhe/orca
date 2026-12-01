/** A string column from an untyped SQLite row, or undefined when absent or another type. */
export function readStringColumn(row: unknown, column: string): string | undefined {
  if (typeof row !== 'object' || row === null || !(column in row)) {
    return undefined
  }
  const value: unknown = row[column]
  return typeof value === 'string' ? value : undefined
}
