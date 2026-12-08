// T04: lead → oportunidade → proposta com preço do catálogo → reserva → pedido; aparece no Registro de vendas.
import { expect, test } from '@playwright/test';
import { login, mobile, uniq } from './helpers';

test('venda rápida explica política ausente e estoque a conferir', async ({ page }) => {
  let configured = false;
  const paging = { has_more: false, next_cursor: null };
  await page.route('**/api/v1/commercial-policy', route => route.fulfill({ json: { data: configured ? { revision: 1 } : null } }));
  await page.route('**/api/v1/contacts?**', route => route.fulfill({ json: { data: [{ id: 'cliente-teste', name: 'Cliente de teste' }], page: paging } }));
  await page.route('**/api/v1/catalog/products?**', route => {
    const params = new URL(route.request().url()).searchParams;
    const pending = params.get('catalog_status') === 'PENDING' && params.get('q') === 'Bike importada';
    const active = !params.has('catalog_status') && ['Bike liberada', '7891234567890'].includes(params.get('q') ?? '');
    const bike = { id: 'bike-liberada', name: 'Bike liberada', sale_price_cents: '249000', counts: { available: 2 } };
    const data = pending ? [{ id: 'bike-importada', name: 'Bike importada', sale_price_cents: '249000', counts: { available: null } }]
      : active ? [bike] : !params.has('catalog_status') && params.get('q') === 'Bike'
        ? [bike, { ...bike, id: 'outra-bike', name: 'Outra bike' }] : [];
    return route.fulfill({ json: { data, page: paging } });
  });
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/venda-rapida');
  await expect(page.getByText('Política comercial não configurada')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Configurar política comercial' })).toHaveAttribute('href', '/app/configuracoes?secao=loja');
  const fillSale = async () => {
    await page.getByLabel('Buscar por nome ou celular').fill('Cliente de teste');
    await page.getByRole('button', { name: 'Cliente de teste' }).click();
    await page.getByLabel('Buscar produto').fill('Bike liberada');
    await page.getByRole('button', { name: /Bike liberada/ }).click();
    await expect(page.getByLabel('Valor (R$)')).toHaveValue('2.490,00');
  };
  await fillSale();
  const confirmSale = page.getByRole('button', { name: /Confirmar venda/ });
  await expect(confirmSale).toBeDisabled();

  configured = true;
  await page.reload();
  await page.getByLabel('Buscar produto').fill('Bike importada');
  await expect(page.getByText('Estoque a conferir')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Conferir estoque de Bike importada' })).toHaveAttribute('href', '/app/estoque/bike-importada');
  await expect(confirmSale).toBeDisabled();
  await page.getByLabel('Buscar produto').fill('Produto inexistente');
  await expect(page.getByText('Nenhum produto encontrado.')).toBeVisible();
  await expect(page.getByText('Estoque a conferir')).toHaveCount(0);
  await fillSale();
  await expect(confirmSale).toBeEnabled();
  await expect(page.getByLabel('Recebido no caixa da loja')).not.toBeChecked();
  const search = page.getByLabel('Buscar produto');
  await search.fill('Bike');
  await search.press('Enter');
  await expect(page.getByRole('button', { name: /Outra bike/ })).toBeVisible();
  await expect(page.getByLabel('Quantidade de Bike liberada')).toHaveValue('1');
  await search.fill('7891234567890');
  await search.press('Enter');
  await expect(page.getByLabel('Quantidade de Bike liberada')).toHaveValue('2');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  const values = page.getByLabel('Valor (R$)');
  await expect(values).toHaveValue('4.980,00');
  await page.getByRole('button', { name: 'Dividir pagamento' }).click();
  await values.nth(0).fill('2000');
  await expect(confirmSale).toBeDisabled();
  await values.nth(1).fill('2980');
  await expect(confirmSale).toBeEnabled();
});

test('venda completa até pedido confirmado (sem cobrança fictícia)', async ({ page, request }) => {
  const token = (await (await request.post('/api/v1/dev/login', { data: { email: 'dono@ninebike.local' } })).json()).data.access_token;
  const h = { authorization: `Bearer ${token}` };
  const pol = await (await request.get('/api/v1/commercial-policy', { headers: h })).json();
  if (!pol.data) await request.post('/api/v1/admin/policy-versions', { headers: { ...h, 'idempotency-key': crypto.randomUUID() },
    data: { expected_revision: 0, reservation_minutes: 2880, quote_validity_minutes: 10080, seller_max_discount_bps: 500 } });
  const bike = `Venda E2E ${uniq()}`;
  await request.post('/api/v1/catalog/products', { headers: { ...h, 'idempotency-key': crypto.randomUUID() }, data: { name: bike, initial_quantity: 1, sale_price_cents: '990000' } });

  await login(page, 'dono@ninebike.local');
  const lead = `Comprador ${uniq()}`;
  await page.goto('/app/pipeline');
  await page.getByRole('button', { name: 'Novo lead' }).click();
  const dlg = page.getByRole('dialog', { name: 'Novo lead' });
  await dlg.getByLabel('Nome').fill(lead);
  await dlg.getByLabel('Celular').fill(mobile());
  await dlg.getByRole('button', { name: 'Salvar lead' }).click();
  await page.getByRole('dialog', { name: lead }).getByRole('link', { name: 'Criar proposta' }).click();

  await page.getByLabel('Adicionar produto').fill(bike);
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.getByRole('button', { name: 'Adicionar' }).click();
  await page.getByRole('button', { name: 'Salvar proposta' }).click();
  await expect(page.getByRole('heading', { name: `Proposta · ${lead}` })).toBeVisible();
  await expect(page.getByText('R$ 9.900,00').last()).toBeVisible();

  await page.getByRole('button', { name: 'Reservar estoque' }).click();
  await expect(page.getByText(/Reservado até/)).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar pedido' }).click();
  await expect(page.getByRole('heading', { name: /Pedido #\d+/ })).toBeVisible();
  await expect(page.locator('.stat').filter({ hasText: 'Pagamento' })).toContainText('Aguardando pagamento');
  await expect(page.locator('.stat').filter({ hasText: 'Nota fiscal' })).toContainText('Rascunho');
  await expect(page.getByRole('link', { name: 'Ver negociação' })).toBeVisible();
  await page.getByRole('button', { name: 'Registrar recebimento' }).click();
  const payment = page.getByRole('dialog', { name: 'Registrar recebimento' });
  await expect(payment.getByLabel('Onde recebeu?')).toContainText('Fora do caixa');
  await expect(payment.getByLabel('Valor recebido (R$)')).toHaveValue('9.900,00');
  await payment.getByLabel('Referência do pagamento').fill('Pix externo de teste');
  await payment.getByRole('button', { name: 'Salvar recebimento' }).click();
  await expect(page.locator('.stat').filter({ hasText: 'Pagamento' })).toContainText('Pago · recebimento registrado');

  // O rascunho da venda pode ser aberto e revisado antes de aprovar.
  await page.getByRole('button', { name: 'Abrir rascunho' }).click();
  await expect(page.getByText('Emissão no sistema fiscal da loja')).toBeVisible();
  await expect(page.getByText('Pix externo de teste', { exact: false })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Total da nota' })).toContainText('9.900,00');
  await page.getByLabel('Modelo fiscal').click();
  await page.getByRole('option', { name: 'NFC-e (modelo 65)' }).click();
  await expect(page.getByRole('button', { name: 'Validar' })).toBeDisabled();
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await page.getByRole('button', { name: 'Validar' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Pendências para validar' })).toContainText('NCM');

  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/app/vendas');
  await expect(page.getByRole('row').filter({ hasText: lead })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.goto('/app');
  await page.getByRole('link', { name: 'Nova proposta' }).click();
  await page.getByRole('searchbox', { name: 'Buscar cliente por nome ou celular' }).fill(lead);
  await page.getByRole('link', { name: new RegExp(lead) }).click();
  await expect(page.getByLabel('Adicionar produto')).toBeVisible();
});
