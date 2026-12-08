import { expect, test } from '@playwright/test';
import { login, mobile, uniq } from './helpers';

test('cadastra conta parcelada, dá baixa parcial e estorna ao reabrir no celular', async ({ page, request }) => {
  const auth = await request.post('/api/v1/dev/login', { data: { email: 'dono@ninebike.local' } });
  const token = (await auth.json()).data.access_token;
  const customer = `Cliente Recebíveis ${uniq()}`;
  const contact = await request.post('/api/v1/contacts', {
    headers: { authorization: `Bearer ${token}`, 'idempotency-key': crypto.randomUUID() },
    data: { name: customer, mobile_phone: mobile() },
  });
  expect(contact.status()).toBe(201);
  const description = `Cobrança QA ${uniq()}`;
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/financeiro?secao=receber');
  await page.getByRole('button', { name: 'Nova conta a receber' }).click();
  const form = page.getByRole('dialog', { name: 'Nova conta a receber' });
  await form.getByLabel('Buscar cliente').fill(customer);
  await form.getByRole('button', { name: customer }).click();
  await form.getByLabel('Histórico').fill(description);
  await form.getByLabel('Valor total').fill('150,00');
  await form.getByLabel('Número de parcelas').fill('2');
  await form.getByRole('combobox', { name: 'Intervalo entre parcelas' }).press('Space');
  await expect(page.getByRole('option', { name: 'Mensal' })).toBeVisible();
  await page.keyboard.press('Escape');
  await form.getByRole('button', { name: 'Salvar conta' }).click();
  await expect(form).toBeHidden();
  await page.getByRole('searchbox', { name: 'Buscar conta' }).fill(description);
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  const first = page.getByRole('row').filter({ hasText: `${description} · 1/2` });
  await expect(first).toContainText('75,00');
  await expect(page.getByRole('row').filter({ hasText: `${description} · 2/2` })).toContainText('75,00');
  await first.getByRole('button', { name: 'Dar baixa' }).click();
  const pay = page.getByRole('dialog', { name: 'Dar baixa' });
  await pay.getByLabel('Valor recebido').fill('25,00');
  await pay.getByRole('button', { name: 'Confirmar baixa' }).click();
  await expect(first).toContainText('50,00');

  await page.setViewportSize({ width: 375, height: 760 });
  await page.reload();
  await page.getByRole('searchbox', { name: 'Buscar conta' }).fill(description);
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await first.getByRole('button', { name: `${description} · 1/2` }).click();
  await page.getByRole('button', { name: 'Estornar baixa' }).click();
  const reversal = page.getByRole('dialog', { name: 'Estornar baixa' });
  await reversal.getByLabel('Motivo').fill('Conferência do teste');
  await reversal.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByText('Estornada', { exact: true })).toBeVisible();
  await expect(first).toContainText('75,00');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test('agenda parcelas pela ficha do pedido e o recebimento aparece na venda', async ({ page, request }) => {
  const auth = await request.post('/api/v1/dev/login', { data: { email: 'dono@ninebike.local' } });
  const token = (await auth.json()).data.access_token;
  const headers = { authorization: `Bearer ${token}` };
  const post = (path: string, data: unknown) => request.post(path, { headers: { ...headers, 'idempotency-key': crypto.randomUUID() }, data });
  const policy = await request.get('/api/v1/commercial-policy', { headers });
  if (!(await policy.json()).data) {
    expect((await post('/api/v1/admin/policy-versions', { expected_revision: 0, reservation_minutes: 120,
      quote_validity_minutes: 2880, seller_max_discount_bps: 500 })).status()).toBe(201);
  }
  const contact = await post('/api/v1/contacts', { name: `Comprador parcelado ${uniq()}`, mobile_phone: mobile() });
  const product = await post('/api/v1/catalog/products', { name: `Produto parcelado ${uniq()}`, initial_quantity: 1, sale_price_cents: '12000' });
  expect(contact.status()).toBe(201);
  expect(product.status()).toBe(201);
  const order = await post('/api/v1/quick-sales', {
    contact_id: (await contact.json()).data.id, items: [{ product_id: (await product.json()).data.id, quantity: 1 }],
    payments: [{ method: 'CREDIT', amount_cents: '12000', installments: 2, received: false }],
  });
  expect(order.status()).toBe(201);
  const id = (await order.json()).data.id;
  await login(page, 'dono@ninebike.local');
  await page.goto(`/app/vendas/${id}`);
  await page.getByRole('link', { name: 'Agendar parcelas' }).click();
  await page.getByRole('button', { name: 'Agendar parcelas' }).click();
  const form = page.getByRole('dialog', { name: 'Agendar parcelas do pedido' });
  await form.getByLabel('Número de parcelas').fill('2');
  await form.getByRole('button', { name: 'Salvar conta' }).click();
  const first = page.getByRole('row').filter({ hasText: /· 1\/2/ });
  await first.getByRole('button', { name: 'Dar baixa' }).click();
  await page.getByRole('dialog', { name: 'Dar baixa' }).getByRole('button', { name: 'Confirmar baixa' }).click();
  await expect(first).toContainText('Recebida');
  await page.goto(`/app/vendas/${id}`);
  await expect(page.getByRole('link', { name: 'Ver parcelas' })).toBeVisible();
  await expect(page.getByText('Em aberto R$ 60,00', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Registrar recebimento' })).toHaveCount(0);
});
