// Serviço: vende como item do catálogo, sem saldo, reserva física ou movimento de estoque.
import { beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser;
beforeAll(async () => { owner = await makeUser('OWNER'); seller = await makeUser('SELLER'); });

const tag = () => Math.random().toString(36).slice(2, 8);
const create = (body: Record<string, unknown>) => call('POST', '/api/v1/catalog/products', { user: owner, body });
const service = async (name = `Revisão ${tag()}`) =>
  (await create({ name, type: 'SERVICE', initial_quantity: 0, sale_price_cents: '15000' })).body.data.id as string;
const contact = async () => (await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Balcão', mobile_phone: randomMobile() } })).body.data.id as string;
const sell = async (items: Array<{ product_id: string; quantity: number }>, total: string) =>
  call('POST', '/api/v1/quick-sales', { user: seller, body: { contact_id: await contact(), items, payments: [{ method: 'PIX', amount_cents: total }] } });
const stockRows = async (id: string) => {
  const [row] = await admin`select (select count(*)::int from inventory.inventory_movements where product_id = ${id}) movements,
    (select count(*)::int from inventory.quantity_balances where product_id = ${id}) balances`;
  return row;
};
const noStock = { movements: 0, balances: 0 };

describe('serviços no catálogo', () => {
  it('vende o mesmo serviço várias vezes sem estoque', async () => {
    const id = await service();
    for (let i = 0; i < 2; i++) {
      const sale = await sell([{ product_id: id, quantity: 2 }], '30000');
      expect(sale.status).toBe(201);
      expect(sale.body.data.total_cents).toBe('30000');
      const order = await call('GET', `/api/v1/orders/${sale.body.data.id}`, { user: seller });
      expect(order.body.data.items).toMatchObject([{ product_id: id, quantity: 2, line_total_cents: '30000' }]);
    }
    expect(await stockRows(id)).toEqual(noStock);
  });

  it('na venda mista, só a peça compromete estoque', async () => {
    const id = await service();
    const part = (await create({ name: `Câmara ${tag()}`, type: 'ACCESSORY', initial_quantity: 1, sale_price_cents: '1000' })).body.data.id as string;
    const items = [{ product_id: id, quantity: 1 }, { product_id: part, quantity: 1 }];
    expect((await sell(items, '16000')).status).toBe(201);
    const [balance] = await admin`select on_hand, committed from inventory.quantity_balances where product_id = ${part}`;
    expect(balance).toEqual({ on_hand: 1, committed: 1 });
    // A peça acabou: a falta dela continua bloqueando a venda.
    expect((await sell(items, '16000')).body.details.reason).toBe('insufficient_quantity');
    expect(await stockRows(id)).toEqual(noStock);
  });

  it('recusa quantidade inicial e operações de estoque', async () => {
    expect((await create({ name: 'Revisão', type: 'SERVICE', initial_quantity: 1 })).status).toBe(422);
    const id = await service();
    const base = { product_id: id, expected_inventory_version: 1, reason: 'Teste' };
    for (const [path, body] of [['receipts', { ...base, quantity: 1 }], ['adjustments', { ...base, quantity_delta: 1 }], ['recounts', { ...base, counted_quantity: 1 }]] as const) {
      const r = await call('POST', `/api/v1/inventory/${path}`, { user: owner, body });
      expect([path, r.status, r.body.details?.reason]).toEqual([path, 422, 'service_without_stock']);
    }
    expect(await stockRows(id)).toEqual(noStock);
  });

  it('ativa como serviço um item importado, sem contagem', async () => {
    const [p] = await admin`insert into inventory.products (name, sku, active, migration_pending, sale_price_cents)
      values ('SERVIÇO DE MECANICA', ${'OLIST-' + tag()}, false, true, 45000) returning id`;
    const open = (body: Record<string, unknown>) => call('POST', `/api/v1/catalog/products/${p.id}/opening`, { user: owner,
      body: { expected_version: 1, expected_inventory_version: 1, type: 'SERVICE', reason: 'Serviço', ...body } });
    expect((await open({ counted_quantity: 5 })).status).toBe(422);
    expect((await open({ counted_quantity: 0 })).status).toBe(200);
    expect((await call('GET', `/api/v1/catalog/products/${p.id}`, { user: seller })).body.data).toMatchObject({
      type: 'SERVICE', active: true, migration_pending: false, counts: { known: false, reason: 'service', available: null } });
    expect((await sell([{ product_id: p.id, quantity: 1 }], '45000')).status).toBe(201);
    expect(await stockRows(p.id)).toEqual(noStock);
  });

  it('cancela a venda e recebe devolução sem criar estoque', async () => {
    const id = await service();
    const cancelled = await sell([{ product_id: id, quantity: 1 }], '15000');
    expect((await call('POST', `/api/v1/orders/${cancelled.body.data.id}/cancellations`, { user: owner, body: { expected_version: 1, reason: 'Desistiu' } })).status).toBe(200);
    const part = (await create({ name: `Pneu ${tag()}`, type: 'ACCESSORY', initial_quantity: 1, sale_price_cents: '1000' })).body.data.id as string;
    const sale = await sell([{ product_id: id, quantity: 2 }, { product_id: part, quantity: 1 }], '31000');
    const path = `/api/v1/orders/${sale.body.data.id}/returns`;
    const request = await call('POST', path, { user: owner, body: { reason: 'Refazer', items: [{ position: 0, quantity: 1 }, { position: 1, quantity: 1 }] } });
    const receipt = await call('POST', `${path}/${request.body.data.id}/receipt`, { user: owner, body: {
      items: [{ position: 0, disposition: 'AVAILABLE' }, { position: 1, disposition: 'AVAILABLE' }] } });
    expect(receipt.status).toBe(200);
    expect(await stockRows(id)).toEqual(noStock);
    const [balance] = await admin`select on_hand, committed from inventory.quantity_balances where product_id = ${part}`;
    expect(balance).toEqual({ on_hand: 1, committed: 0 });
  });

  it('filtra por tipo e fica fora de estoque baixo, custo pendente e catálogo da Karen', async () => {
    const name = `Sangria ${tag()}`;
    const id = await service(name);
    const list = async (type: string) => (await call('GET', `/api/v1/catalog/products?q=${encodeURIComponent(name)}&type=${type}`, { user: seller })).body.data.map((x: { id: string }) => x.id);
    expect(await list('SERVICE')).toEqual([id]);
    expect(await list('ACCESSORY')).toEqual([]);
    expect((await call('GET', '/api/v1/dashboard', { user: owner })).body.data.low_stock.map((x: { id: string }) => x.id)).not.toContain(id);

    const month = new Date().toISOString().slice(0, 7) + '-01';
    const unknown = async () => (await call('GET', `/api/v1/reports/management-result?month=${month}`, { user: owner })).body.data.cogs_unknown_items;
    const before = await unknown();
    expect((await sell([{ product_id: id, quantity: 1 }], '15000')).status).toBe(201);
    expect(await unknown()).toBe(before);

    const { token } = (await call('POST', '/api/v1/admin/agent-clients', { user: owner, body: { name: 'IA', scopes: ['catalog.read'] } })).body.data;
    expect((await call('GET', `/agent/v1/products?q=${encodeURIComponent(name)}`, { token })).body.data).toEqual([]);
    expect((await call('GET', `/agent/v1/products/${id}`, { token })).status).toBe(404);
  });
});
