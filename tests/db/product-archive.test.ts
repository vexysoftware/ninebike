// Retirar do catálogo e restaurar: preserva histórico e SKU, some da busca e da venda, volta ao restaurar.
import { beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser;
beforeAll(async () => {
  owner = await makeUser('OWNER'); seller = await makeUser('SELLER');
  const [{ n }] = await admin`select count(*)::int n from identity.commercial_policies`;
  if (n === 0) await call('POST', '/api/v1/admin/policy-versions', { user: owner, body: { expected_revision: 0, reservation_minutes: 120, quote_validity_minutes: 2880, seller_max_discount_bps: 500 } });
});

describe('arquivar e restaurar produto', () => {
  it('arquivado some da busca e da venda rápida; histórico e SKU ficam; restaurar devolve', async () => {
    const tag = `Arq${Math.random().toString(36).slice(2, 7)}`;
    const p = (await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: `Capacete ${tag}`, type: 'ACCESSORY', initial_quantity: 3, sale_price_cents: '15000' } })).body.data;
    const contact = (await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Comprador', mobile_phone: randomMobile() } })).body.data.id;
    const sale = { contact_id: contact, items: [{ product_id: p.id, quantity: 1 }], payments: [{ method: 'PIX', amount_cents: '15000' }] };
    expect((await call('POST', '/api/v1/quick-sales', { user: seller, body: sale })).status).toBe(201);
    const [{ v }] = await admin`select version v from inventory.products where id = ${p.id}`;

    expect((await call('POST', `/api/v1/catalog/products/${p.id}/archive`, { user: owner, body: { expected_version: v, reason: 'fora de linha' } })).status).toBe(200);
    expect((await call('GET', `/api/v1/catalog/products?q=${tag}`, { user: seller })).body.data).toHaveLength(0);
    expect((await call('POST', '/api/v1/quick-sales', { user: seller, body: sale })).status).toBe(422);
    const [{ moves }] = await admin`select count(*)::int moves from inventory.inventory_movements where product_id = ${p.id}`;
    expect(moves).toBeGreaterThan(0);
    const [{ items }] = await admin`select count(*)::int items from sales.order_items where product_id = ${p.id}`;
    expect(items).toBe(1);
    // SKU segue reservado ao produto arquivado.
    expect((await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: 'Outro', type: 'ACCESSORY', initial_quantity: 0, sku: p.sku } })).status).toBe(422);

    // A equipe opera o catálogo: o vendedor também restaura.
    expect((await call('POST', `/api/v1/catalog/products/${p.id}/restore`, { user: seller, body: { expected_version: v + 1 } })).status).toBe(200);
    expect((await call('POST', `/api/v1/catalog/products/${p.id}/restore`, { user: owner, body: { expected_version: v + 2 } })).status).toBe(409);
    expect((await call('GET', `/api/v1/catalog/products?q=${tag}`, { user: seller })).body.data).toHaveLength(1);
    expect((await call('POST', '/api/v1/quick-sales', { user: seller, body: sale })).status).toBe(201);
    const audits = await admin`select action, before_after from audit.audit_events where resource_type = 'product' and resource_id = ${p.id} and action in ('product.archived', 'product.restored') order by occurred_at`;
    expect(audits.map((a) => a.action)).toEqual(['product.archived', 'product.restored']);
    expect(audits[1].before_after).toMatchObject({ before: { active: false, archived_reason: 'fora de linha' }, after: { active: true }, changed: expect.arrayContaining(['active']) });
  });
});
