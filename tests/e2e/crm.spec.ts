// Jornada T02: lead sem CPF → oportunidade → movimento no pipeline sem gerar pagamento; ordem persiste após recarregar.
import { expect, test } from '@playwright/test';
import { login, mobile, uniq } from './helpers';

test('lead sem CPF vira oportunidade e muda de etapa pelo menu acessível', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  const name = `Lead E2E ${uniq()}`;
  await page.goto('/app/pipeline');
  await page.getByRole('button', { name: 'Novo lead' }).click();
  const dlg = page.getByRole('dialog', { name: 'Novo lead' });
  await dlg.getByLabel('Nome').fill(name);
  await dlg.getByLabel('Celular').fill(mobile());
  await dlg.getByLabel(/E-mail/).fill(`${uniq()}@example.test`);
  await dlg.getByLabel('Origem do atendimento').click();
  await page.getByRole('option', { name: 'Indicação', exact: true }).click();
  await dlg.getByLabel(/Valor estimado/).fill('2.490,00');
  await dlg.getByLabel(/Previsão de compra/).fill('2027-01-15');
  await dlg.getByLabel(/Próximo contato/).fill('2027-01-08T10:30');
  await dlg.getByLabel(/Resumo do atendimento/).fill('Quer testar uma bike urbana.');
  await dlg.getByRole('button', { name: 'Salvar lead' }).click();
  await expect(page.getByRole('dialog', { name })).toBeVisible();
  await expect(page.getByRole('dialog', { name }).getByText('Origem: Indicação')).toBeVisible();
  await expect(page.getByRole('dialog', { name }).getByText('Quer testar uma bike urbana.')).toBeVisible();
  await expect(page.getByRole('dialog', { name }).getByText('Retornar ao cliente')).toBeVisible();
  await page.getByRole('dialog', { name }).getByRole('button', { name: 'Fechar' }).click();

  const novo = page.getByRole('region', { name: 'Quer comprar' });
  await expect(novo.getByRole('link', { name })).toBeVisible();
  await novo.getByRole('button', { name: `Mover ${name} para…` }).click();
  const mv = page.getByRole('dialog', { name: `Mover “${name}”` });
  await mv.getByLabel('Etapa').click();
  await page.getByRole('option', { name: 'Vai à loja', exact: true }).click();
  await mv.getByRole('button', { name: 'Mover' }).click();
  await expect(page.getByRole('region', { name: 'Vai à loja' }).getByRole('link', { name })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('region', { name: 'Vai à loja' }).getByRole('link', { name })).toBeVisible();

  // Perdido exige motivo
  await page.getByRole('region', { name: 'Vai à loja' }).getByRole('button', { name: `Mover ${name} para…` }).click();
  await page.getByRole('dialog', { name: `Mover “${name}”` }).getByLabel('Etapa').click();
  await page.getByRole('option', { name: 'Não comprou', exact: true }).click();
  await page.getByRole('dialog', { name: `Mover “${name}”` }).getByRole('button', { name: 'Mover' }).click();
  const loss = page.getByRole('dialog', { name: 'Motivo da perda' });
  await loss.getByLabel('Motivo').fill('Preço acima do orçamento');
  await loss.getByRole('button', { name: 'Registrar perda' }).click();
  await expect(page.getByRole('region', { name: 'Não comprou' }).getByRole('link', { name })).toBeVisible();
});

test('cadastro: CPF inválido mostra erro no campo; observação opcional', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/contatos');
  await page.getByRole('button', { name: 'Novo contato' }).click();
  const dlg = page.getByRole('dialog', { name: 'Novo contato' });
  await dlg.getByLabel('Nome').fill(`Cliente ${uniq()}`);
  await dlg.getByLabel('Celular').fill(mobile());
  await dlg.getByText('Mais dados (opcionais)').click();
  await dlg.getByLabel(/CPF/).fill('111.222.333-00');
  await dlg.getByRole('button', { name: 'Salvar contato' }).click();
  await expect(dlg.getByRole('alert')).toContainText('CPF é inválido');
});

test('proprietário edita e consulta o endereço na ficha do cliente', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/contatos');
  await page.getByRole('button', { name: 'Novo contato' }).click();
  const newContact = page.getByRole('dialog', { name: 'Novo contato' });
  const name = `Endereço E2E ${uniq()}`;
  await newContact.getByLabel('Nome').fill(name);
  await newContact.getByLabel('Celular').fill(mobile());
  await newContact.getByRole('button', { name: 'Salvar contato' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();

  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Editar contato' });
  await form.getByText('Endereço', { exact: true }).click();
  const address = form.locator('details').filter({ has: page.getByText('Endereço', { exact: true }) });
  await address.getByLabel('Logradouro').fill('Rua de Teste');
  await address.getByLabel('Número').fill('35');
  await address.getByLabel('Cidade').fill('São Paulo');
  await address.getByLabel('UF').fill('sp');
  await form.getByText('Endereço de cobrança', { exact: true }).click();
  const billing = form.locator('details').filter({ has: page.getByText('Endereço de cobrança', { exact: true }) });
  await billing.getByLabel('Logradouro').fill('Av. de Cobrança');
  await form.getByText('Dados fiscais', { exact: true }).click();
  await form.getByLabel('Isento de inscrição estadual').check();
  await form.getByLabel('E-mail para notas fiscais').fill('NOTA@EXAMPLE.TEST');
  await form.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByText('Rua de Teste, 35 · São Paulo – SP', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Rua de Teste, 35 · São Paulo – SP', { exact: true })).toBeVisible();
  await expect(page.getByText('Av. de Cobrança', { exact: true })).toBeVisible();
  await expect(page.getByText('Isento', { exact: true })).toBeVisible();
  await expect(page.getByText('nota@example.test', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await form.getByText('Endereço de cobrança', { exact: true }).click();
  await billing.getByLabel('Logradouro').clear();
  await form.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByText('Av. de Cobrança', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Rua de Teste, 35 · São Paulo – SP', { exact: true })).toBeVisible();

  await page.goto('/app/contatos');
  await expect(page.getByRole('heading', { name: 'Contatos' })).toBeVisible();
  await page.getByLabel('Buscar contato').fill(name);
  await page.getByLabel('Cidade').fill('São Paulo');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('São Paulo – SP');
  await page.getByRole('button', { name: 'Fornecedores', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Limpar filtros' })).toBeVisible();
  await expect(page.getByRole('link', { name })).toHaveCount(0);
  await page.locator('main').getByRole('button', { name: 'Clientes', exact: true }).click();
  await expect(page.getByRole('link', { name })).toBeVisible();
});

test('arraste por teclado reordena dentro da etapa e persiste', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page, 'dono@ninebike.local');
  const a = `Ordem ${uniq()}`; const b = `Ordem ${uniq()}`;
  for (const n of [a, b]) {
    await page.goto('/app/pipeline');
    await page.getByRole('button', { name: 'Novo lead' }).click();
    const dlg = page.getByRole('dialog', { name: 'Novo lead' });
    await dlg.getByLabel('Nome').fill(n);
    await dlg.getByLabel('Celular').fill(mobile());
    await dlg.getByRole('button', { name: 'Salvar lead' }).click();
    await page.getByRole('dialog', { name: n }).getByRole('button', { name: 'Fechar' }).click();
  }
  const col = page.getByRole('region', { name: 'Quer comprar' });
  const titles = async () => (await col.locator('.opp-card .title').allInnerTexts()).filter((t) => t === a || t === b);
  expect(await titles()).toEqual([a, b]);
  await page.waitForLoadState('networkidle');
  const handle = col.getByRole('button', { name: `Arrastar ${b}` });
  await handle.scrollIntoViewIfNeeded();
  await handle.focus();
  await expect(handle).toBeFocused();
  const announcement = page.locator('[id^=DndLiveRegion]');
  await page.keyboard.press('Space');
  await expect(announcement).toContainText(`Sobre ${b}`);
  // O sensor registra o listener de setas no próximo timer para ignorar o espaço que o ativou.
  await page.evaluate(() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)));
  await page.keyboard.press('ArrowUp');
  await expect(announcement).toContainText(`Sobre ${a}`);
  const saved = page.waitForResponse((r) => r.url().endsWith('/moves') && r.request().method() === 'POST');
  await page.keyboard.press('Space');
  expect((await saved).ok()).toBe(true);
  await expect.poll(titles).toEqual([b, a]);
  await page.reload();
  await expect.poll(titles).toEqual([b, a]);
});
test('rolagem e carregamento de uma etapa cheia da pipeline', async ({ page }) => {
  await login(page, 'dono@ninebike.local');
  const makeCard = (index: number) => ({
    id: `deal-${index}`, contact_id: 'contact', contact_name: 'Alexandra Medeiros de Albuquerque',
    mobile_phone: null, stage_id: 'novo', position: index, owner_id: 'owner', owner_name: 'Loja',
    title: `Negociação ${index}`, expected_value_cents: null, last_activity_at: null, next_contact_at: null,
    version: 1, source: 'manual', tags: [], expected_purchase_date: null, lost_reason: null,
  });
  const makeStage = (id: string, name: string, cards: ReturnType<typeof makeCard>[], total: number, next_cursor: string | null) =>
    ({ id, name, kind: 'OPEN', position: 1, version: 1, cards_version: 1, total, cards, next_cursor });

  await page.route('**/api/v1/pipeline-stages?*', (route) => route.fulfill({ json: { data: [
    makeStage('novo', 'Quer comprar', Array.from({ length: 100 }, (_, i) => makeCard(i + 1)), 101, 'next-page'),
    makeStage('contato', 'Vai à loja', [], 0, null), makeStage('proposta', 'Proposta', [], 0, null),
  ] } }));
  await page.route('**/api/v1/pipeline-stages/novo/opportunities?*', (route) => {
    expect(new URL(route.request().url()).searchParams.get('cursor')).toBe('next-page');
    return route.fulfill({ json: { data: [makeCard(101)], page: { next_cursor: null, has_more: false } } });
  });

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/app/pipeline');
    const column = page.getByRole('region', { name: 'Quer comprar' });
    const list = column.getByRole('group', { name: 'Quer comprar' });
    await expect(column.getByRole('link', { name: 'Negociação 100', exact: true })).toBeAttached();
    await list.focus();
    await expect(list).toBeFocused();
    expect(await list.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    await list.hover({ position: { x: 8, y: 12 } });
    await page.mouse.wheel(0, 300);
    await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await expect(column.getByRole('heading')).toBeInViewport();
    await column.getByRole('button', { name: /Carregar mais/ }).click();
    await expect(column.getByRole('link', { name: 'Negociação 101', exact: true })).toBeVisible();
    await expect(column.getByRole('button', { name: /Carregar mais/ })).toHaveCount(0);
  }
});
