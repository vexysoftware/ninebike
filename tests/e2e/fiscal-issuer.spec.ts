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
