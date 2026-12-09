// Carga administrativa. Sem --apply, toda a operação termina com rollback.
import { spawnSync } from 'node:child_process';
import postgres from 'postgres';

const [file, countArg, flag, extra] = process.argv.slice(2);
const count = Number(countArg);
const sqlPreview = flag === '--sql-preview';
const apply = flag === '--apply';
if (!file || !Number.isSafeInteger(count) || count < 1 || (flag && !sqlPreview && !apply) || extra
    || (!sqlPreview && !process.env.DATABASE_URL)) {
  console.error('Uso: node scripts/import-olist-contact-associates.mjs <CSV> <total esperado> [--apply | --sql-preview]');
  process.exit(1);
}

const parseCsv = String.raw`
import csv
import json
import re
import sys

columns = {"ID", "CNPJ Cliente", "Nome Cliente", "Contato", "Setor", "E-mail", "Telefone", "Ramal"}
with open(sys.argv[1], encoding="utf-8-sig", newline="") as source:
    first = source.readline()
    source.seek(0)
    reader = csv.DictReader(source, delimiter=max((";", ","), key=first.count), strict=True)
    headers = reader.fieldnames or []
    if len(headers) != len(columns) or set(headers) != columns:
        sys.exit(1)
    rows = list(reader)

if (len(rows) != int(sys.argv[2])
        or any(None in r or None in r.values() or not re.fullmatch(r"[0-9]+", r["ID"].strip()) for r in rows)
        or len({r["ID"].strip() for r in rows}) != len(rows)):
    sys.exit(1)
print(json.dumps(rows, ensure_ascii=False))
`;
const parsed = spawnSync('python', ['-X', 'utf8', '-c', parseCsv, file, countArg], { encoding: 'utf8' });
if (parsed.status !== 0) {
  console.error('Confira o formato, a quantidade e os IDs das pessoas vinculadas no CSV. O comando usa Python 3.');
  process.exit(1);
}

const rows = JSON.parse(parsed.stdout);
const ownerEmail = process.env.OLIST_IMPORT_OWNER_EMAIL?.trim().toLowerCase() || null;
const sqlText = (text) => text === null ? 'null' : `convert_from(decode('${Buffer.from(text).toString('base64')}', 'base64'), 'UTF8')`;
const load = `
  do $$
  declare
    owner_id uuid; owner_count int; original jsonb; result jsonb; created int := 0;
  begin
    select (array_agg(p.id))[1], count(*) into owner_id, owner_count
      from identity.profiles p join identity.user_roles r on r.user_id = p.id
      where p.active and r.role = 'OWNER' and (${sqlText(ownerEmail)} is null or p.email = ${sqlText(ownerEmail)});
    if owner_count <> 1 then
      raise exception 'Indique um proprietário ativo em OLIST_IMPORT_OWNER_EMAIL.';
    end if;
    for original in select value from jsonb_array_elements(${sqlText(JSON.stringify(rows))}::jsonb)
      order by btrim(value->>'ID') loop
      result := integrations.import_olist_contact_associate(jsonb_build_object('actor_id', owner_id), null, original);
      created := created + (result->>'created')::boolean::integer;
    end loop;
    insert into olist_contact_associate_totals values (${count}, created, ${count} - created);
  end $$;
`;
const prepare = `
  set local lock_timeout = '5s';
  create temporary table olist_contact_associate_totals
    (registros integer, criados integer, ja_vinculados integer) on commit drop;
`;

if (sqlPreview) {
  console.log(`begin;\n${prepare}${load}\nselect * from olist_contact_associate_totals;\nrollback;`);
} else {
  const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
  const rollback = Symbol('prévia com rollback');
  let totals;
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe(prepare);
      await tx.unsafe(load);
      [totals] = await tx`select * from olist_contact_associate_totals`;
      if (!apply) throw rollback;
    });
  } catch (error) {
    if (error !== rollback) {
      console.error(error.message?.startsWith('NB:') || error.message?.startsWith('Indique um proprietário')
        ? error.message : `Carga revertida (${error.code ?? 'falha na conexão'}).`);
      process.exitCode = 1;
    }
  } finally {
    await sql.end();
  }
  if (!process.exitCode) console.log(JSON.stringify({ modo: apply ? 'gravação' : 'prévia com rollback', ...totals }, null, 2));
}
