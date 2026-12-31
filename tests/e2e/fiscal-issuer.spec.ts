import { expect, test } from '@playwright/test';
import { login } from './helpers';

test('salvar o emitente pede a senha e continua sozinho depois de confirmada', async ({ page }) => {
  const sent: string[] = [];
  await page.route('**/api/v1/admin/fiscal-configurations', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    sent.push(route.request().postDataJSON().issuer.state);
    // A primeira tentativa chega sem confirmação recente, como em produção.
    if (sent.length === 1) return route.fulfill({ status: 403, json: { code: 'MFA_RECENCY_REQUIRED', message: 'Confirme o segundo fator para continuar.', details: {} } });
    return route.fulfill({ json: { data: { version: 2 } } });
  });
  await page.route('**/api/v1/auth/confirm-password', (route) => route.fulfill({ json: { data: {} } }));
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/configuracoes?secao=loja');
  const card = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Fiscal · emitente' }) });
  await card.getByLabel('Razão social').fill('LOJA FICTICIA LTDA');
  await card.getByLabel('CNPJ').fill('11.222.333/0001-81');
  await card.getByLabel('UF').fill('RJ');
  await card.getByRole('combobox', { name: 'Regime' }).click();
  await page.getByRole('option', { name: 'Simples Nacional' }).click();
  await card.getByRole('button', { name: 'Salvar emitente' }).click();
  const ask = page.getByRole('dialog', { name: 'Confirme sua senha' });
  await ask.getByLabel('Senha do Ninebike').fill('senha-ficticia');
  await ask.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByText('Emitente salvo.')).toBeVisible();
  expect(sent).toEqual(['RJ', 'RJ']);
});

test('dados da loja continuam na tela depois de salvar, e salvar de novo não apaga nada', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/configuracoes?secao=loja');
  const card = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Dados da loja e cupom' }) });
  const line = `Rua Fictícia ${Date.now()}`;
  const saved = () => page.waitForResponse((r) => r.url().endsWith('/api/v1/admin/store') && r.request().method() === 'PATCH' && r.ok());
  await card.getByLabel('Endereço').fill(line);
  for (let i = 0; i < 2; i++) {
    const reload = page.waitForResponse((r) => r.url().endsWith('/api/v1/store'));
    await Promise.all([saved(), card.getByRole('button', { name: 'Salvar' }).click()]);
    await reload;
    await expect(card.getByLabel('Endereço')).toHaveValue(line);
  }
  await page.reload();
  await expect(card.getByLabel('Endereço')).toHaveValue(line);
});
