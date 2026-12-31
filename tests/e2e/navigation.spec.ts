import { expect, test } from '@playwright/test';
import { login } from './helpers';

test('menu rola sem mover a página e mantém o perfil à vista', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await login(page, 'dono@ninebike.local');
  const nav = page.locator('.sidebar nav');
  const signOut = page.getByRole('button', { name: 'Sair da conta' });
  await nav.getByText('Clientes', { exact: true }).click();
  await expect(nav.getByRole('link', { name: 'Configurações' })).toBeVisible();
  await expect(nav.locator('#nav-gestao').getByRole('link', { name: 'Configurações' })).toHaveCount(0);
  await nav.getByText('Gestão', { exact: true }).click();
  await expect(signOut).toBeInViewport();
  // O painel cresce enquanto carrega e o navegador ajusta a rolagem: mede só depois de pronto.
  await expect(page.locator('main .skeleton')).toHaveCount(0, { timeout: 20000 });
  const initialScroll = await page.evaluate(() => window.scrollY);
  await nav.hover();
  await page.mouse.wheel(0, 750);
  await expect.poll(() => nav.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.mouse.wheel(0, 2200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(initialScroll);
  await expect(signOut).toBeInViewport();
});

test('sair da conta pede confirmação', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  const signOut = page.getByRole('button', { name: 'Sair da conta' });
  const ask = page.getByRole('dialog', { name: 'Sair da conta?' });
  await signOut.click();
  await ask.getByRole('button', { name: 'Continuar aqui' }).click();
  await expect(ask).toBeHidden();
  await expect(signOut).toBeVisible();
  await signOut.click();
  await ask.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/entrar/);
});

test('o tema alterna entre claro e escuro, persiste e preserva a tela', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/estoque');
  const button = page.getByRole('button', { name: /Alternar tema/ });
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await button.click();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(page).toHaveURL(/\/app\/estoque$/);
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await button.click();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole('button', { name: 'Abrir menu' });
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'Fechar menu' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Sair da conta' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toBeFocused();
});

test('a largura do menu ajusta por arraste e teclado, some ao recolher e persiste', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, 'dono@ninebike.local');
  const sidebar = page.locator('.sidebar');
  const width = async () => Math.round((await sidebar.boundingBox())!.width);
  const handle = page.getByRole('separator', { name: 'Largura do menu' });
  expect(await width()).toBe(200);
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(320, box.y + 300, { steps: 6 });
  await page.mouse.up();
  await expect.poll(width).toBe(320);
  await page.reload();
  await expect.poll(width).toBe(320);
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', '336');
  await page.getByRole('button', { name: 'Recolher menu' }).click();
  // Recolhido, não sobra ícone nem logo: só o botão de abrir.
  await expect(sidebar.getByRole('link')).toHaveCount(0);
  await expect(page.locator('.brand-mark')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Expandir menu' })).toBeFocused();
  await page.getByRole('button', { name: 'Expandir menu' }).click();
  await expect.poll(width).toBe(336);
  await handle.dblclick();
  await expect.poll(width).toBe(200);
  await page.getByRole('button', { name: 'Recolher menu' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expandir menu' })).toBeVisible();
  await expect(sidebar.getByRole('link')).toHaveCount(0);
});

test('a busca rápida abre pelo teclado e leva à tela escolhida', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.keyboard.press('Control+k');
  const input = page.getByRole('combobox', { name: 'Buscar tela, contato ou produto' });
  await expect(input).toBeFocused();
  await input.fill('negociacoes');
  await expect(page.getByRole('option', { name: 'Negociações' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/app\/pipeline$/);
  await expect(page.getByRole('dialog', { name: 'Busca rápida' })).toBeHidden();
  await page.getByRole('button', { name: 'Busca rápida' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Busca rápida' })).toBeFocused();
});
