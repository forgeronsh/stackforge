import { Failure } from "../failure.ts";
import { MySql } from "./mysql.ts";
import { Postgres } from "./postgres.ts";
import { checkStatement, type SqlEngine } from "./statement.ts";
import type { SqlAnswer, SqlParam } from "./value.ts";
import type { SqlChannel, SqlLogin } from "./wire.ts";

/** An open connection. It runs one statement at a time. */
export class SqlConnection {
  /** Whether it can run another statement. */
  reusable = true;

  private constructor(
    private readonly engine: SqlEngine,
    private readonly client: Postgres | MySql,
    private readonly write: boolean,
    readonly channel: SqlChannel,
  ) {}

  /** Signs in. */
  static async open(
    engine: SqlEngine,
    channel: SqlChannel,
    login: SqlLogin,
  ): Promise<SqlConnection> {
    const client = await (engine === "postgres" ? Postgres : MySql).open(channel, login);
    return new SqlConnection(engine, client, login.write, channel);
  }

  /** Runs one statement; throws a `Failure` when it is refused, or its answer too large. */
  async query(sql: string, params: readonly SqlParam[]): Promise<SqlAnswer> {
    checkStatement(this.engine, sql, this.write);
    // Until the statement ends well, nobody knows what the server says next.
    this.reusable = false;
    const answer = await this.client.query(sql, params);
    this.reusable = true;
    if (Failure.is(answer)) throw answer;
    return answer;
  }
}
