-- Empties the BALLAST database for a move to another chain (testnet → mainnet, docs/MAINNET.md §6, adım 1). Owner
-- decision 2026-11-28: the testnet's data is deleted, not archived. THIS CANNOT BE UNDONE.
--
-- Drops every schema of the database except Postgres' own and `public` (whose tables are dropped too): the indexer's
-- index schemas (ballast_<slot>_<id>), the views schema ballast_live, Ponder's RPC cache ponder_sync, the bot's and the
-- site's data ballast_app (X accounts, bot launches, sign-ins) and the chain claim ballast_meta. The database, its
-- user and password stay; the next containers start on an empty database and claim it for their chain.
--
-- Only with every BALLAST container stopped except postgres (api, indexer-blue, indexer-green, web, xbot, keeper):
-- a running indexer would recreate its schema at once. Run on the server (Coolify → Servers → Terminal):
--
--   docker exec -i postgres-<service uuid> psql -U ballast -d ballast -v ON_ERROR_STOP=1 < wipe-database.sql
--
-- or paste the block below into `docker exec -it postgres-<service uuid> psql -U ballast -d ballast`. It prints what
-- it dropped and, last, the schemas left (only `public`).

begin;

do $$
declare
  s text;
  t text;
begin
  for s in
    select nspname from pg_namespace
     where nspname not in ('public', 'information_schema')
       and nspname not like 'pg\_%'
     order by nspname
  loop
    execute format('drop schema %I cascade', s);
    raise notice 'dropped schema %', s;
  end loop;
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('drop table public.%I cascade', t);
    raise notice 'dropped table public.%', t;
  end loop;
end $$;

commit;

select nspname as schemas_left from pg_namespace
 where nspname not in ('information_schema') and nspname not like 'pg\_%'
 order by 1;
