import { expect, test } from '@playwright/test';
import { login, settled } from './helpers';

test('o seletor da despesa abre sem deslocar o modal e funciona no desktop e no celular', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/financeiro');
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 760 });
    await page.getByRole('button', { name: 'Nova despesa' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nova despesa' });
    const trigger = dialog.getByRole('combobox', { name: 'Categoria' });
    await settled(dialog);
    const before = await dialog.boundingBox();
    await trigger.click();
    const list = dialog.getByRole('listbox');
    await expect(list).toBeVisible();
    const box = (await list.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect.poll(() => dialog.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await dialog.boundingBox()).toEqual(before);
    await trigger.press('Escape');
    await expect(list).toBeHidden();
    await expect(dialog).toBeVisible();
    await trigger.press('ArrowDown');
    const option = list.getByRole('option').last();
    const name = (await option.innerText()).trim();
    await option.click();
    await expect(trigger).toHaveText(name);
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toBeHidden();
  }
});

test('o caixa tem ações alinhadas e a operação da loja abre sem política comercial', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/configuracoes?secao=loja');
  await expect(page.getByRole('heading', { name: 'Etapas das negociações' })).toBeVisible();
  await expect(page.getByText('Política comercial', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Renomear' }).first().click();
  const stage = page.getByRole('dialog', { name: 'Renomear etapa' });
  await expect(stage.getByRole('textbox', { name: 'Nome da etapa' })).toBeFocused();
  await stage.getByRole('button', { name: 'Cancelar' }).click();

  await page.route('**/api/v1/cash?date=*', (route) => route.fulfill({ json: { data: null } }));
  await page.goto('/app/caixa');
  const open = page.getByRole('button', { name: 'Abrir caixa' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Abrir caixa' });
  await settled(dialog);
  const cancel = (await dialog.getByRole('button', { name: 'Cancelar' }).boundingBox())!;
  const confirm = (await dialog.getByRole('button', { name: 'Abrir', exact: true }).boundingBox())!;
  expect(cancel.y).toBe(confirm.y);
  expect(confirm.x - cancel.x - cancel.width).toBeGreaterThanOrEqual(8);
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(open).toBeFocused();
});
