create table products (
  id int auto_increment primary key,
  name varchar(50) not null,
  price decimal(10, 2),
  added datetime not null default '2026-06-01',
  details json
);
insert into products (name, price) values ('Table', 120), ('Chair', 45.5), ('Shelf', null);
create table everything (
  id int primary key, tiny tinyint, yes tinyint(1), small smallint, medium mediumint, big bigint,
  bigger bigint unsigned, real4 float, real8 double, exact decimal(30, 3), words varchar(20),
  fixed char(3), day date, clock time(1), plain datetime, moment timestamp(3) null, born year,
  doc json, raw varbinary(10), more blob, essay text, feeling enum('good', 'bad'), bits bit(10)
);
set time_zone = '+00:00';
insert into everything values (
  1, -2, 1, -300, -70000, 42, 18446744073709551615, 0.1, 1e300, 12345678901234567890.123,
  'é "x"', 'ab', '2026-12-25', '-30:30:00.5', '2026-12-25 02:00:00', '2026-12-25 02:00:00.25',
  2026, '{"a": [1, 2.5]}', x'00ff', x'0001', 'long', 'good', b'1000000001'
);
insert into everything (id) values (2);
create procedure lamps(wanted varchar(50)) select name, price from products where name = wanted;
