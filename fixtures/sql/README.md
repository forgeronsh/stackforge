# Conversations with real databases

The PostgreSQL and MySQL clients exist in Rust (`crates/sf-sql`) and in TypeScript
(`packages/host-core/src/sql`). Both replay these files and must send the same bytes and read the same
answers.

- `conversations.json`: what a client sent and what a real server answered, with the tables of
  `postgres.sql` and `mysql.sql`.
- `statements.json`: which statements are let through, with and without `write`.

To record again, load the two `.sql` files in throwaway servers, then:

```sh
SF_SQL_POSTGRES=127.0.0.1:5432 SF_SQL_MYSQL=127.0.0.1:3306 cargo test -p sf-sql record -- --ignored
```
