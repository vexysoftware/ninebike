import { expect, test } from '@playwright/test';
import { login, uniq } from './helpers';

test('perfil individual salva o nome e a foto quadrada em WebP', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.getByRole('link', { name: 'Editar meu perfil' }).click();
  const name = 'Equipe QA ' + uniq();
  await page.getByLabel('Nome de exibição').fill(name);
  await page.getByRole('button', { name: 'Salvar nome' }).click();
  await expect(page.getByRole('link', { name: 'Editar meu perfil' })).toContainText(name);

  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 96; canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#d06223'; ctx.fillRect(0, 0, 96, 64);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('input[type="file"]').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
  const crop = page.getByRole('dialog', { name: 'Ajustar foto' });
  await expect(crop.getByRole('button', { name: 'Usar foto' })).toBeEnabled();
  await crop.getByRole('slider', { name: 'Zoom' }).press('ArrowRight');
  await crop.getByRole('button', { name: 'Usar foto' }).click();
  await expect(page.getByRole('img', { name: 'Minha foto' })).toHaveAttribute('src', /^data:image\/webp;base64,/);
  await page.reload();
  await expect(page.getByLabel('Nome de exibição')).toHaveValue(name);
  await expect(page.getByRole('img', { name: 'Minha foto' })).toBeVisible();
  await page.getByRole('button', { name: 'Remover foto' }).click();
  await expect(page.getByRole('img', { name: 'Minha foto' })).toHaveCount(0);
  await page.getByLabel('Nome de exibição').fill('dono');
  await page.getByRole('button', { name: 'Salvar nome' }).click();
  await expect(page.getByRole('link', { name: 'Editar meu perfil' })).toContainText('dono');
});

test('calendário e opções das integrações cabem no celular nos dois temas', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/app/caixa');
  const open = page.getByRole('button', { name: /Data do caixa/ });
  await open.click();
  let dialog = page.getByRole('dialog', { name: 'Data do caixa' });
  await expect(dialog.getByRole('button', { pressed: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Mês anterior' }).click();
  await expect(dialog.getByRole('button', { name: 'Próximo mês' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Hoje', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await page.getByRole('button', { name: /Alternar tema/ }).click();
  await page.goto('/app/configuracoes?secao=integracoes');
  const permission = page.getByRole('checkbox', { name: 'Consultar produtos, preço e estoque' });
  await expect(permission).toBeVisible();
  await permission.check();
  await expect(permission).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
