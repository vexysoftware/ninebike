-- Retirar do catálogo (arquivar) e restaurar, com trilha antes/depois.
-- Arquivar preserva movimentos, itens de pedido e o SKU (que continua reservado ao produto);
-- o produto some da busca, da venda rápida e de novas propostas/entradas. Restaurar devolve tudo isso;
-- o importado ainda não conferido volta para a fila "a conferir" e só é vendido depois da conferência.
create or replace function api.product_archive(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; x inventory.products%rowtype;
begin
  perform identity.require_actor(v_actor, 'catalog.manage');
  select * into x from inventory.products where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if not x.active and x.archived_reason is not null then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'already_archived')); end if;
  update inventory.products set active = false, archived_reason = btrim(p->>'reason'), version = version + 1, updated_at = now()
   where id = p_id;
  perform audit.record(p_ctx, 'product.archived', 'product', p_id, audit.diff(
    jsonb_build_object('active', x.active, 'archived_reason', x.archived_reason),
    jsonb_build_object('active', false, 'archived_reason', btrim(p->>'reason'))));
  return jsonb_build_object('id', p_id, 'version', x.version + 1);
end $$;

create or replace function api.product_restore(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; x inventory.products%rowtype;
begin
  perform identity.require_actor(v_actor, 'catalog.manage');
  select * into x from inventory.products where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if x.active or x.archived_reason is null then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'not_archived')); end if;
  -- Importado ainda não conferido (inclui os arquivados vindos do Olist): volta para a fila "a conferir".
  -- Só a conferência de estoque libera a venda, então o produto continua inativo.
  if x.migration_pending then
    update inventory.products set archived_reason = null, version = version + 1, updated_at = now() where id = p_id;
    perform audit.record(p_ctx, 'product.restored', 'product', p_id, audit.diff(
      jsonb_build_object('active', false, 'archived_reason', x.archived_reason),
      jsonb_build_object('active', false, 'archived_reason', null, 'pending', true, 'note', nullif(btrim(p->>'reason'), ''))));
    return jsonb_build_object('id', p_id, 'version', x.version + 1, 'pending', true);
  end if;
  if x.tracking is null then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'product_type_required')); end if;
  update inventory.products set active = true, archived_reason = null, version = version + 1, updated_at = now() where id = p_id;
  perform audit.record(p_ctx, 'product.restored', 'product', p_id, audit.diff(
    jsonb_build_object('active', false, 'archived_reason', x.archived_reason),
    jsonb_build_object('active', true, 'archived_reason', null, 'note', nullif(btrim(p->>'reason'), ''))));
  return jsonb_build_object('id', p_id, 'version', x.version + 1, 'pending', false);
end $$;

revoke execute on function api.product_restore(jsonb, uuid, jsonb) from public, anon, authenticated;
grant execute on function api.product_restore(jsonb, uuid, jsonb), api.product_archive(jsonb, uuid, jsonb) to ninebike_api;
