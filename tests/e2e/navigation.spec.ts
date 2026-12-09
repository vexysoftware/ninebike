import { expect, test } from '@playwright/test';
import { login } from './helpers';

test('menu rola sem mover a página e mantém o perfil à vista', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await login(page, 'dono@ninebike.local');
  const nav = page.locator('.sidebar nav');
  const signOut = page.getByRole('button', { name: 'Sair da conta' });
  await nav.getByText('Atendimento', { exact: true }).click();
  await expect(nav.getByRole('link', { name: 'Configurações' })).toBeVisible();
  await expect(nav.locator('#nav-gestao').getByRole('link', { name: 'Configurações' })).toHaveCount(0);
  await nav.getByText('Gestão', { exact: true }).click();
  await expect(signOut).toBeInViewport();
  const initialScroll = await page.evaluate(() => window.scrollY);
  await nav.hover();
  await page.mouse.wheel(0, 750);
  await expect.poll(() => nav.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.mouse.wheel(0, 2200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(initialScroll);
  await expect(signOut).toBeInViewport();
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
