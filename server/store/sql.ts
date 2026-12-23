import { getDb } from "../db.ts";

export type Row = Record<string, string | number | null>;
export const db = () => getDb();
export const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
export const json = <T>(v: unknown): T | undefined => (typeof v === "string" ? (JSON.parse(v) as T) : undefined);
