// EST/LOJ: catálogo, unidades, movimentos e permissões no PostgreSQL real.
import { beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeApp, makeUser, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser;
beforeAll(async () => { owner = await makeUser('OWNER'); seller = await makeUser('SELLER'); });

const create = (body: object, u = owner) => call('POST', '/api/v1/catalog/products', { user: u, body });
const get = async (id: string, u = owner) => (await call('GET', `/api/v1/catalog/products/${id}`, { user: u })).body.data;

it('ficha técnica preserva zeros do GTIN, aceita edição parcial e mantém o saldo', async () => {
  const manager = await makeUser('MANAGER');
  const gtin = '0123456789012';
  const created = await create({ name: 'Peça com ficha técnica', type: 'ACCESSORY', initial_quantity: 3,
    technical_details: { gtin, description: 'Rosca fina', gross_weight_kg: '0,125' } }, manager);
  expect(created.status).toBe(201);
  const { id, version } = created.body.data;
  const byBarcode = await call('GET', `/api/v1/catalog/products?q=${gtin}`, { user: seller });
  expect(byBarcode.body.data.map((p: { id: string }) => p.id)).toEqual([id]);
  expect(byBarcode.body.data[0]).not.toHaveProperty('technical_details');
  const patch = (user: TestUser, technical_details: object, expected_version = version) =>
    call('PATCH', `/api/v1/catalog/products/${id}`, { user, body: { expected_version, technical_details } });
  for (const details of [{ gtin: 12345678 }, { net_weight_kg: '-1' }, { package_length_cm: '1,2345' }, { minimum_stock: 4 }]) {
    expect((await patch(manager, details)).status).toBe(422);
  }
  expect((await patch(manager, { description: null, package_length_cm: 25.5 })).status).toBe(200);
  expect((await patch(owner, { gtin: null })).status).toBe(409);
  const product = await get(id, seller);
  expect(product.technical_details).toEqual({ gtin, gross_weight_kg: 0.125, package_length_cm: 25.5 });
  expect(product.counts.available).toBe(3);
});

it('paginação do catálogo continua após nome com caracteres fora do alfabeto latino', async () => {
  await create({ name: 'Cursor QA 1 — Câmbio 🚲', initial_quantity: 0 });
  await create({ name: 'Cursor QA 2 — Capacete', initial_quantity: 0 });
  const query = '/api/v1/catalog/products?q=Cursor+QA&limit=1';
  const first = await call('GET', query, { user: seller });
  expect(first.status).toBe(200);
  expect(first.body.data[0].name).toBe('Cursor QA 1 — Câmbio 🚲');
  const second = await call('GET', `${query}&cursor=${encodeURIComponent(first.body.page.next_cursor)}`, { user: seller });
  expect(second.status).toBe(200);
  expect(second.body.data[0].name).toBe('Cursor QA 2 — Capacete');
  expect(second.body.page.next_cursor).toBeNull();
});

describe('cadastro com quantidade inicial', () => {
  it('3 bikes sem série → 3 unidades internas, 3 movimentos RECEIPT, disponível 3', async () => {
    const r = await create({ name: 'Caloi Elite Carbon', initial_quantity: 3, sale_price_cents: '1290000', acquisition_cost_cents: '850000' });
    expect(r.status).toBe(201);
    const p = await get(r.body.data.id);
    expect(p.type).toBe('BIKE');
    expect(p.sku).toMatch(/^NB-\d{5}$/);
    expect(p.units).toHaveLength(3);
    expect(p.units.every((u: any) => u.serial_number === null && /^BK-\d{6}$/.test(u.internal_code))).toBe(true);
    expect(p.counts).toMatchObject({ known: true, physical_on_hand: 3, available: 3, reserved: 0 });
    const [{ n }] = await admin`select count(*)::int n from inventory.inventory_movements where product_id = ${r.body.data.id} and kind = 'RECEIPT'`;
    expect(n).toBe(3);
  });

  it('quantidade zero não cria movimento nem unidade fictícia', async () => {
    const r = await create({ name: 'Modelo sem estoque', initial_quantity: 0 });
    const p = await get(r.body.data.id);
    expect(p.units).toEqual([]);
    expect(p.counts.available).toBe(0);
    expect(p.movements).toEqual([]);
  });

  it('série preenchida duplicada é negada (e nada é gravado); série ausente permitida', async () => {
    await create({ name: 'Série A', initial_quantity: 1, initial_units: [{ serial_number: 'WTU-123-XY' }] });
    const dup = await create({ name: 'Série B', initial_quantity: 2, initial_units: [{ serial_number: null }, { serial_number: ' wtu-123-xy ' }] });
    expect(dup.status).toBe(422);
    const [{ n }] = await admin`select count(*)::int n from inventory.products where name = 'Série B'`;
    expect(n).toBe(0);
  });

  it('acessório usa saldo por quantidade; custo ausente fica null (não zero)', async () => {
    const r = await create({ name: 'Câmara 29', type: 'ACCESSORY', initial_quantity: 10, sale_price_cents: '4990' });
    const p = await get(r.body.data.id);
    expect(p.counts).toMatchObject({ physical_on_hand: 10, available: 10 });
    expect(p.reference_cost_cents).toBeNull();
    expect(p.units).toBeNull();
  });

  it('mesma Idempotency-Key não duplica produto nem entrada', async () => {
    const key = crypto.randomUUID();
    const body = { name: 'Idem Bike', initial_quantity: 2 };
    const a = await call('POST', '/api/v1/catalog/products', { user: owner, key, body });
    const b = await call('POST', '/api/v1/catalog/products', { user: owner, key, body });
    expect(b.body.data.id).toBe(a.body.data.id);
    const [{ n }] = await admin`select count(*)::int n from inventory.inventory_units u join inventory.products p on p.id = u.product_id where p.name = 'Idem Bike'`;
    expect(n).toBe(2);
  });
});

describe('vendedora opera catálogo e estoque', () => {
  it('consulta custo e movimentos e registra entrada', async () => {
    const r = await create({ name: 'Oggi 7.2', initial_quantity: 1, sale_price_cents: '650000', acquisition_cost_cents: '400000' });
    const p = await get(r.body.data.id, seller);
    expect(p).toHaveProperty('reference_cost_cents');
    expect(p.units[0]).toHaveProperty('acquisition_cost_cents', '400000');
    expect(p.movements.length).toBeGreaterThan(0);
    expect(p.sale_price_cents).toBe('650000');
    const w = await call('POST', '/api/v1/inventory/receipts', { user: seller, body: { product_id: r.body.data.id, expected_inventory_version: p.inventory_version, quantity: 1, reason: 'Entrada QA' } });
    expect(w.status).toBe(201);
    const patch = await call('PATCH', `/api/v1/catalog/products/${r.body.data.id}`, { user: seller, body: { expected_version: p.version, sale_price_cents: '1' } });
    expect(patch.status).toBe(200);
  });
});

describe('entradas, ajustes e recontagem', () => {
  it('entradas concorrentes com a mesma versão de estoque: uma grava, outra 409', async () => {
    const r = await create({ name: 'Concorrente', initial_quantity: 0 });
    const v = (await get(r.body.data.id)).inventory_version;
    const body = { product_id: r.body.data.id, expected_inventory_version: v, quantity: 1, reason: 'Compra NF 10' };
    const [a, b] = await Promise.all([
      call('POST', '/api/v1/inventory/receipts', { user: owner, body }),
      call('POST', '/api/v1/inventory/receipts', { user: owner, body }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((await get(r.body.data.id)).units).toHaveLength(1);
  });

  it('baixa de bike exige identificar a unidade; recontagem registra diferença compensatória', async () => {
    const r = await create({ name: 'Recontar', initial_quantity: 3 });
    let p = await get(r.body.data.id);
    const noIds = await call('POST', '/api/v1/inventory/adjustments', { user: owner, body: { product_id: p.id, expected_inventory_version: p.inventory_version, quantity_delta: -1, reason: 'Avaria' } });
    expect(noIds.status).toBe(422);
    const adj = await call('POST', '/api/v1/inventory/adjustments', { user: owner, body: { product_id: p.id, expected_inventory_version: p.inventory_version, quantity_delta: -1, unit_ids: [p.units[0].id], reason: 'Avaria' } });
    expect(adj.status).toBe(201);
    p = await get(p.id);
    expect(p.counts.physical_on_hand).toBe(2);
    const rc = await call('POST', '/api/v1/inventory/recounts', { user: owner, body: { product_id: p.id, expected_inventory_version: p.inventory_version, counted_quantity: 1, observed_unit_ids: [p.units[0].id], reason: 'Inventário mensal' } });
    expect(rc.status).toBe(201);
    expect(rc.body.data.difference).toBe(-1);
    p = await get(p.id);
    expect(p.counts.physical_on_hand).toBe(1);
    expect(p.movements.map((m: any) => m.kind)).toEqual(expect.arrayContaining(['RECEIPT', 'ADJUSTMENT_OUT', 'RECOUNT_OUT']));
  });

  it('acessório não fica negativo', async () => {
    const r = await create({ name: 'Bomba', type: 'ACCESSORY', initial_quantity: 2 });
    const p = await get(r.body.data.id);
    const adj = await call('POST', '/api/v1/inventory/adjustments', { user: owner, body: { product_id: p.id, expected_inventory_version: p.inventory_version, quantity_delta: -3, reason: 'x' } });
    expect(adj.status).toBe(409);
    expect((await get(p.id)).counts.physical_on_hand).toBe(2);
  });

  it('identificação de série depois do cadastro; duplicada negada', async () => {
    const r = await create({ name: 'Identificar', initial_quantity: 2 });
    const p = await get(r.body.data.id);
    const ok = await call('PATCH', `/api/v1/inventory/units/${p.units[0].id}/identification`, { user: owner, body: { expected_version: 1, serial_number: 'ABC-999' } });
    expect(ok.status).toBe(200);
    const dup = await call('PATCH', `/api/v1/inventory/units/${p.units[1].id}/identification`, { user: owner, body: { expected_version: 1, serial_number: 'abc-999' } });
    expect(dup.status).toBe(422);
  });

  it('PATCH de produto não aceita quantidade/saldo; arquivar bloqueia entrada', async () => {
    const r = await create({ name: 'Arquivar', initial_quantity: 0 });
    expect((await call('PATCH', `/api/v1/catalog/products/${r.body.data.id}`, { user: owner, body: { expected_version: 1, available: 5 } })).status).toBe(422);
    expect((await call('POST', `/api/v1/catalog/products/${r.body.data.id}/archive`, { user: owner, body: { expected_version: 1, reason: 'Fora de linha' } })).status).toBe(200);
    const p = await get(r.body.data.id);
    const rec = await call('POST', '/api/v1/inventory/receipts', { user: owner, body: { product_id: p.id, expected_inventory_version: p.inventory_version, quantity: 1, reason: 'x' } });
    expect(rec.status).toBe(422);
  });
});

describe('fotos', () => {
  it('finaliza WebP, atualiza a capa e mantém a foto anterior', async () => {
    const id = (await create({ name: 'Modelo com capa', initial_quantity: 0 })).body.data.id;
    const bytes = Buffer.from('UklGRh4AAABXRUJQVlA4IBEAAAAwAQCdASoBAAEAAUAmJaQAA3AAAP7/3N2QA=', 'base64');
    const app = makeApp({ storage: {
      createSignedUpload: async () => ({ upload_url: 'https://storage.example.org/signed', token: 'qa' }),
      download: async () => bytes,
      remove: async () => {},
      createSignedRead: async () => 'https://storage.example.org/read',
    } });
    const register = () => call('POST', '/api/v1/attachments', { handler: app, user: owner,
      body: { product_id: id, content_type: 'image/webp', size_bytes: bytes.length } });
    const complete = (photo: string) => call('POST', '/api/v1/attachments/' + photo + '/complete?cover=1', { handler: app, user: owner });
    const first = (await register()).body.data.id;
    expect((await complete(first)).body.data.state).toBe('READY');
    const next = (await register()).body.data.id;
    expect((await complete(next)).body.data.state).toBe('READY');
    expect((await get(id)).primary_photo_id).toBe(next);
    expect((await get(id)).photos.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([first, next]));
    await complete(first);
    expect((await get(id)).primary_photo_id).toBe(next);
  });


  it('sem Storage configurado → capacidade indisponível (nunca sucesso fictício)', async () => {
    const r = await create({ name: 'Com foto', initial_quantity: 0 });
    const a = await call('POST', '/api/v1/attachments', { user: owner, body: { product_id: r.body.data.id, content_type: 'image/png', size_bytes: 100 } });
    expect(a.status).toBe(503);
    expect(a.body.code).toBe('CAPABILITY_UNAVAILABLE');
  });
});

describe('histórico imutável', () => {
  it('movimento de estoque não aceita UPDATE/DELETE', async () => {
    const r = await create({ name: 'Imutável', initial_quantity: 1 });
    await expect(admin`update inventory.inventory_movements set reason = 'x' where product_id = ${r.body.data.id}`).rejects.toThrow(/append-only/);
    await expect(admin`delete from inventory.inventory_movements where product_id = ${r.body.data.id}`).rejects.toThrow(/append-only/);
  });
});
