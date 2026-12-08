import { expect, test } from '@playwright/test';
import { login, mobile, uniq } from './helpers';

test('a ficha permite inativar e reativar um contato pelo celular', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/contatos');
  const name = 'Cliente teste ' + uniq();
  await page.getByRole('button', { name: 'Novo contato' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nome').fill(name);
  await dialog.getByLabel('Celular').fill(mobile());
  await dialog.getByRole('button', { name: 'Salvar contato' }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Inativar cadastro' }).click();
  await dialog.getByLabel('Motivo').fill('Conferência de cadastro');
  await dialog.getByRole('button', { name: 'Inativar cadastro' }).click();
  await expect(page.getByText('Inativo', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nova oportunidade' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Reativar cadastro' }).click();
  await dialog.getByLabel('Motivo').fill('Cadastro conferido');
  await dialog.getByRole('button', { name: 'Reativar cadastro' }).click();
  await expect(page.getByText('Ativo', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nova oportunidade' })).toBeVisible();
});
