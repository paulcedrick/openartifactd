import { SQL } from "bun";

export type Db = SQL;

export async function openDb(url: string): Promise<Db> {
  const sql = new SQL(url);
  const schema = await Bun.file(new URL("./schema.sql", import.meta.url)).text();
  await sql.unsafe(schema);
  return sql;
}
