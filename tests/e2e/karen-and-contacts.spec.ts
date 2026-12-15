import { expect, test } from '@playwright/test';
import { login, mobile, uniq } from './helpers';

test('Vendas IA mostra a visita e preserva o resumo da Karen', async ({ page, request }) => {
  const session = await request.post('/api/v1/dev/login', { data: { email: 'dono@ninebike.local' } });
  const owner = (await session.json()).data.access_token;
  const key = await request.post('/api/v1/admin/agent-clients', {
    headers: { authorization: `Bearer ${owner}`, 'idempotency-key': crypto.randomUUID() },
    data: { name: `Karen QA ${uniq()}`, scopes: ['leads.write'] },
  });
  expect(key.status()).toBe(201);
  const token = (await key.json()).data.token;
  const name = `Visita QA ${uniq()}`;
  const note = 'Quer testar a bicicleta antes de comprar. Pretende visitar a loja com a família para decidir o tamanho.';
  const event = await request.post('/agent/v1/lead-signals', { headers: { authorization: `Bearer ${token}` }, data: {
    event_id: crypto.randomUUID(), mobile_phone: mobile(), kind: 'VISIT_INTENT', occurred_at: new Date().toISOString(),
    scheduled_at: new Date(Date.now() + 3600000).toISOString(), name, note,
  } });
  expect(event.status()).toBe(201);
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/visitas');
  await expect(page).toHaveURL(/\/app\/ia$/);
  await expect(page.getByText('Acompanhar visitas com horário marcado')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Vendas IA' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toContainText('Intenção de visita');
  await row.getByRole('button', { name: 'Ver atendimento' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(note)).toBeVisible();
  await dialog.getByRole('button', { name: 'Corrigir dados' }).click();
  await expect(dialog.getByText(note)).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Resumo' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /excluir|apagar|remover/i })).toHaveCount(0);
});

test('adiciona, edita e remove uma pessoa na ficha do contato', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/contatos');
  await page.getByRole('button', { name: 'Novo contato' }).click();
  const form = page.getByRole('dialog', { name: 'Novo contato' });
  await form.getByLabel('Nome').fill(`Cliente QA ${uniq()}`);
  await form.getByLabel('Celular').fill(mobile());
  await form.getByRole('button', { name: 'Salvar contato' }).click();
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Pessoas vinculadas' }) });
  await section.getByRole('button', { name: 'Adicionar pessoa' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nome').fill('Pessoa QA');
  await dialog.getByLabel('Departamento').fill('Compras');
  await dialog.getByRole('button', { name: 'Salvar pessoa' }).click();
  await expect(section.getByText('Pessoa QA')).toBeVisible();
  await section.getByRole('button', { name: 'Editar pessoa' }).click();
  await dialog.getByLabel('Ramal').fill('231');
  await dialog.getByRole('button', { name: 'Salvar pessoa' }).click();
  await expect(section.getByText('Compras · Ramal 231')).toBeVisible();
  await section.getByRole('button', { name: 'Remover vínculo' }).click();
  await dialog.getByRole('button', { name: 'Remover vínculo' }).click();
  await expect(section.getByText('Nenhuma pessoa vinculada.')).toBeVisible();
});
