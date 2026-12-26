/**
 * A client for the databases an Organization already has: the wire protocols of PostgreSQL and
 * MySQL (and MariaDB), as far as one statement at a time needs them. `crates/sf-sql` is the same
 * client in Rust; the conversations recorded in `fixtures/sql/` hold both to the same bytes and
 * the same answers.
 *
 * A statement reads only, unless the connector declares `write`: one statement, whose first word
 * is known, in a transaction the server keeps from writing. What the account may do in the
 * database stays the real barrier.
 */
export { SqlConnection } from "./connection.ts";
export { type DatabaseAddress, type DatabaseQuery, Databases } from "./pool.ts";
export { checkStatement, type SqlEngine } from "./statement.ts";
export type { SqlAnswer } from "./value.ts";
export type { SqlChannel } from "./wire.ts";
