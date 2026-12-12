// The portal uses this subset of D1's SQL interface on both hosting targets.
export type Parameter = string | number | null;
type QueryResult<T> = { results: T[]; meta: { changes: number } };

export interface Statement {
  bind(...values: Parameter[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<QueryResult<T>>;
  run(): Promise<QueryResult<unknown>>;
}

export interface Database {
  prepare(query: string): Statement;
  batch<T = unknown>(statements: Statement[]): Promise<QueryResult<T>[]>;
}
