// Carga administrativa. A prévia usa a mesma transação da gravação, com rollback.
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const [file, countArg, flag, extra] = process.argv.slice(2);
const count = Number(countArg);
if (!file || !Number.isSafeInteger(count) || count < 1 || (flag && flag !== '--apply') || extra || !process.env.DATABASE_URL) {
  console.error('Uso: DATABASE_URL=… node scripts/import-olist-contacts.mjs <prévia privada.json> <total esperado> [--apply]');
  process.exit(1);
}
const input = JSON.parse(readFileSync(file, 'utf8'));
if (!Array.isArray(input) || input.length !== count || new Set(input.map((row) => row.external_id)).size !== count) {
  throw new Error('Lote incompleto ou com IDs de origem repetidos.');
}

const sql = postgres(process.env.DATABASE_URL, { max: 1, transform: { undefined: null } });
const preview = Symbol('preview rollback');
try {
  await sql.begin(async (tx) => {
    await tx`set local lock_timeout = '5s'`;
    await tx`lock table integrations.olist_contact_import, crm.contacts, crm.contact_roles in share row exclusive mode`;
    await tx`create temporary table olist_contacts (
      external_id text primary key check (external_id ~ '^[0-9]+$'), source jsonb not null,
      contact_type text not null, fields jsonb not null, mobile text, document text, flags jsonb not null
    ) on commit drop`;
    await tx`insert into olist_contacts
      select j->>'external_id', j, coalesce(j->>'contact_type', ''), j->'source_fields',
             case when (j->'flags') ? 'celular_compartilhado' then null else j->>'suggested_mobile' end,
             j->>'document_key', j->'flags'
        from jsonb_array_elements(${tx.json(input)}::jsonb) as j`;
    const [changed] = await tx`select count(*)::int as total from olist_contacts i
      join integrations.olist_contact_import s using (external_id)
      where i.fields is distinct from s.source->'source_fields'`;
    if (changed.total) throw new Error(`${changed.total} IDs já importados têm dados diferentes. Reconcilie antes de reaplicar.`);

    const [overlap] = await tx`select count(*)::int as total from olist_contacts i
      where not exists (select 1 from integrations.olist_contact_import s where s.external_id = i.external_id)
        and exists (select 1 from crm.contacts c where c.merged_into_id is null and
          (c.mobile_e164 in (select jsonb_array_elements_text(i.source->'phone_candidates'))
            or i.document in (c.cpf, c.cnpj)))`;
    if (overlap.total) throw new Error(`${overlap.total} registros coincidem com contatos existentes. A carga foi revertida para revisão.`);

    await tx`create temporary table olist_new on commit drop as
      select i.*, gen_random_uuid() as contact_id,
             case i.contact_type
               when 'Cliente' then 'CUSTOMER' when 'Fornecedor' then 'SUPPLIER'
               when 'Vendedor' then 'SALESPERSON' when 'Transportador' then 'CARRIER'
               when '' then null else 'OTHER'
             end as role,
             case lower(btrim(i.fields->>'Tipo pessoa'))
               when 'f' then 'PF' when 'pf' then 'PF' when 'física' then 'PF'
               when 'j' then 'PJ' when 'pj' then 'PJ' when 'jurídica' then 'PJ'
               when 'pessoa física' then 'PF' when 'pessoa jurídica' then 'PJ'
             end as person_type,
             nullif(lower(btrim(i.fields->>'E-mail')), '') as email
        from olist_contacts i
       where not exists (select 1 from integrations.olist_contact_import s where s.external_id = i.external_id)`;
    const ownerEmail = process.env.OLIST_IMPORT_OWNER_EMAIL?.trim().toLowerCase() || null;
    const owners = await tx`select p.id from identity.profiles p join identity.user_roles r on r.user_id=p.id
       where p.active and r.role='OWNER' and (${ownerEmail}::text is null or p.email=${ownerEmail})`;
    if (owners.length !== 1) throw new Error('Indique um proprietário ativo em OLIST_IMPORT_OWNER_EMAIL.');
    const [owner] = owners;
    const created = await tx`insert into crm.contacts (
      id, name, person_type, trade_name, mobile_e164, phone, cpf, cnpj, email, address, tax_details, note, owner_id, imported_at, migration_pending,
      birthday_day, birthday_month, birthday_year
    )
    select contact_id, btrim(fields->>'Nome'), person_type, nullif(btrim(fields->>'Fantasia'), ''), mobile,
           case when length(btrim(fields->>'Fone')) <= 30 then nullif(btrim(fields->>'Fone'), '') end,
           case when person_type is distinct from 'PJ' and crm.valid_cpf(document) and document ~ '^[0-9]{11}$' then document end,
           case when person_type is distinct from 'PF' and crm.valid_cnpj(document) and document ~ '^[0-9]{14}$' then document end,
           case when length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then email end,
           nullif(jsonb_strip_nulls(jsonb_build_object(
             'postal_code', nullif(btrim(fields->>'CEP'), ''), 'street', nullif(btrim(fields->>'Endereço'), ''),
             'number', nullif(btrim(fields->>'Número'), ''), 'complement', nullif(btrim(fields->>'Complemento'), ''),
             'district', nullif(btrim(fields->>'Bairro'), ''), 'city', nullif(btrim(fields->>'Cidade'), ''),
             'state', nullif(upper(btrim(fields->>'Estado')), '')
           )), '{}'::jsonb),
           nullif(jsonb_strip_nulls(jsonb_build_object(
             'state_registration', case when person_type = 'PJ' and upper(btrim(fields->>'IE isento')) is distinct from 'S'
                 and length(btrim(fields->>'IE / RG')) between 1 and 30 then btrim(fields->>'IE / RG') end,
             'state_registration_exempt', case when upper(btrim(fields->>'IE isento')) = 'S' then true end,
             'taxpayer_code', case when btrim(fields->>'Contribuinte') in ('1', '2', '9') then btrim(fields->>'Contribuinte') end,
             'tax_regime_code', case when btrim(fields->>'Código de regime tributário') in ('1', '2', '3', '4') then btrim(fields->>'Código de regime tributário') end,
             'invoice_email', case when length(btrim(fields->>'E-mail para envio de notas fiscais')) <= 254
                 and btrim(fields->>'E-mail para envio de notas fiscais') ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
                 then lower(btrim(fields->>'E-mail para envio de notas fiscais')) end
           )), '{}'::jsonb),
           case when length(btrim(fields->>'Observações')) <= 5000 then nullif(btrim(fields->>'Observações'), '') end,
           ${owner.id}::uuid, now(), coalesce(role = 'CUSTOMER' and mobile is null, false),
           extract(day from born), extract(month from born), extract(year from born)
      from olist_new
      cross join lateral (select case when person_type = 'PF' then crm.olist_birthday(fields->>'Data nascimento') end as born) as birthday`;
    await tx`insert into crm.contact_roles (contact_id, role, active)
      select contact_id, role, coalesce(lower(btrim(fields->>'Situação')) = 'ativo', true)
        from olist_new where role is not null`;
    await tx`insert into integrations.olist_contact_import (external_id, contact_id, source)
      select external_id, contact_id, source from olist_new`;
    if (created.count) await tx`insert into audit.audit_events (actor_kind, action, resource_type, decision, before_after)
      values ('SYSTEM', 'contact.olist_imported', 'contact_import', 'ALLOW', jsonb_build_object('created', ${created.count}::int))`;
    const totals = await tx`select coalesce(r.role, 'SEM_TIPO') as tipo, count(*)::int as total,
      count(*) filter (where c.migration_pending)::int as pendentes
      from olist_contacts i join integrations.olist_contact_import s using (external_id)
      join crm.contacts c on c.id=s.contact_id left join crm.contact_roles r on r.contact_id=c.id
      group by r.role order by tipo`;
    console.log(JSON.stringify({ modo: flag ? 'gravação' : 'prévia com rollback', criados: created.count, já_vinculados: count - created.count, totais: totals }, null, 2));
    if (!flag) throw preview;
  });
} catch (error) {
  if (error !== preview) {
    // Erros do Postgres podem conter os valores da linha. Exponha somente código ou erro de validação.
    console.error(error.code ? `Carga revertida (${error.code}).` : error.message);
    process.exitCode = 1;
  }
} finally {
  await sql.end();
}
