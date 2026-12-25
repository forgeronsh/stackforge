create table products (
  id serial primary key,
  name text not null,
  price numeric(10, 2),
  added timestamptz not null default '2026-06-01'
);
insert into products (name, price) values ('Table', 120), ('Chair', 45.5), ('Shelf', null);
create type mood as enum ('good', 'bad');
create table everything (
  id int primary key, small int2, big int8, bigger int8, real4 float4, real8 float8, nan float8,
  exact numeric, yes bool, words varchar(20), fixed char(3), day date, clock time, plain timestamp,
  moment timestamptz, span interval, doc json, docb jsonb, raw bytea, uid uuid, feeling mood,
  ints int[], texts text[], grid int[][], moments timestamptz[], docs jsonb[], address inet
);
insert into everything values (
  1, -2, 42, 9007199254740993, 0.1, 1e300, 'NaN', 12345678901234567890.123, true, 'é "x"', 'ab',
  '2026-12-25', '12:30:00.5', '2026-12-25 02:00:00', '2026-12-25 02:00:00.25+02', '1 day 2 hours',
  '{"a": [1, 2.5]}', '{"b": null}', '\x00ff', '0b3ca2d0-5cf6-4a3a-9f8a-2f6d6fb2a001', 'good',
  '{1,NULL,3}', array['a "q" \ b', 'NULL', '', 'c,d'], '{{1,2},{3,4}}',
  array['2026-12-25 02:00:00+00'::timestamptz], array['{"a": "b,c"}'::jsonb], '10.0.0.1'
);
insert into everything (id) values (2);
grant select on products, everything to old;
