// T04: lead → oportunidade → proposta com preço do catálogo → reserva → pedido; aparece no Registro de vendas.
import { expect, test } from '@playwright/test';
import { login, mobile, uniq } from './helpers';

test('venda rápida segue direto ao balcão e explica estoque a conferir', async ({ page }) => {
  const paging = { has_more: false, next_cursor: null };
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
  const fillSale = async () => {
    await page.getByLabel('Buscar por nome ou celular').fill('Cliente de teste');
    await page.getByRole('button', { name: 'Cliente de teste' }).click();
    await page.getByLabel('Buscar produto').fill('Bike liberada');
    await page.getByRole('button', { name: /Bike liberada/ }).click();
    await expect(page.getByLabel('Valor (R$)')).toHaveValue('2.490,00');
  };
  const confirmSale = page.getByRole('button', { name: /Confirmar venda/ });
  await expect(confirmSale).toBeDisabled();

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
  await page.getByLabel('Preço unitário de Bike liberada').fill('2400');
  await expect(values).toHaveValue('4.800,00');
  await page.getByLabel('Preço unitário de Bike liberada').fill('2490');
  await page.getByRole('button', { name: 'Dividir pagamento' }).click();
  await values.nth(0).fill('2000');
  await expect(confirmSale).toBeDisabled();
  await values.nth(1).fill('2980');
  await expect(confirmSale).toBeEnabled();
  const price = page.getByLabel('Preço unitário de Bike liberada');
  await price.fill('0');
  await expect(confirmSale).toBeDisabled();
  await price.fill('2.500,50');
  await expect(page.getByText(/Falta.*21,00/)).toBeVisible();
  await values.nth(1).fill('3001');
  await expect(confirmSale).toBeEnabled();
});

test('venda completa com pedido, devolução e revisão fiscal', async ({ page, request }) => {
  test.setTimeout(45000);
  const token = (await (await request.post('/api/v1/dev/login', { data: { email: 'dono@ninebike.local' } })).json()).data.access_token;
  const h = { authorization: `Bearer ${token}` };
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
  await page.getByRole('button', { name: 'Nova solicitação' }).click();
  const returnRequest = page.getByRole('dialog', { name: 'Solicitar devolução' });
  await returnRequest.getByRole('spinbutton').fill('1');
  await returnRequest.getByLabel('Motivo').fill('Conferir troca no balcão');
  await returnRequest.getByRole('button', { name: 'Registrar solicitação' }).click();
  await expect(page.getByText('Em conferência', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar solicitação' }).click();
  const cancelReturn = page.getByRole('dialog', { name: 'Cancelar solicitação' });
  await cancelReturn.getByLabel('Motivo').fill('Cliente ficou com o item');
  await cancelReturn.getByRole('button', { name: 'Confirmar cancelamento' }).click();
  await expect(page.getByText('Motivo do cancelamento: Cliente ficou com o item')).toBeVisible();

  await page.getByRole('button', { name: 'Registrar recebimento' }).click();
  const payment = page.getByRole('dialog', { name: 'Registrar recebimento' });
  await expect(payment.getByLabel('Onde recebeu?')).toContainText('Fora do caixa');
  await expect(payment.getByLabel('Valor recebido (R$)')).toHaveValue('9.900,00');
  await payment.getByLabel('Referência do pagamento').fill('Pix externo de teste');
  await payment.getByRole('button', { name: 'Salvar recebimento' }).click();
  await expect(page.locator('.stat').filter({ hasText: 'Pagamento' })).toContainText('Pago · recebimento registrado');

  await page.getByRole('button', { name: 'Nova solicitação' }).click();
  await returnRequest.getByRole('spinbutton').fill('1');
  await returnRequest.getByLabel('Motivo').fill('Recebimento no balcão');
  await returnRequest.getByRole('button', { name: 'Registrar solicitação' }).click();
  await page.getByRole('button', { name: 'Conferir itens' }).click();
  const receive = page.getByRole('dialog', { name: 'Conferir devolução' });
  await expect(receive.getByRole('button', { name: 'Registrar entrada' })).toBeDisabled();
  await receive.getByRole('combobox').press('Space');
  await page.getByRole('option', { name: 'Separar para inspeção' }).click();
  await receive.getByRole('button', { name: 'Registrar entrada' }).click();
  await expect(page.getByText('Itens recebidos', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Registrar reembolso' }).click();
  const refund = page.getByRole('dialog', { name: 'Registrar reembolso' });
  await refund.getByLabel('Referência do reembolso').fill('Protocolo fictício');
  await refund.getByRole('button', { name: 'Confirmar registro' }).click();
  await expect(page.getByText('Protocolo fictício', { exact: false })).toBeVisible();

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

  await page.goto('/app/contatos');
  await page.getByRole('button', { name: 'Compradores', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Buscar contato' }).fill(lead);
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(page.getByRole('link', { name: lead, exact: true })).toBeVisible();

  await page.goto('/app');
  await page.getByRole('link', { name: 'Nova proposta' }).click();
  await page.getByRole('searchbox', { name: 'Buscar cliente por nome ou celular' }).fill(lead);
  await page.getByRole('link', { name: new RegExp(lead) }).click();
  await expect(page.getByLabel('Adicionar produto')).toBeVisible();
});


test('equipe aprova manualmente o rascunho e uma mudança exige nova revisão', async ({page,request})=>{
  test.setTimeout(90000);
  const token=(await (await request.post('/api/v1/dev/login',{data:{email:'dono@ninebike.local'}})).json()).data.access_token;
  const headers={authorization:'Bearer '+token};
  async function write(path:string, data:unknown,method='POST') {
    const response=await request.fetch('/api/v1/'+path,{method,headers:{...headers,'idempotency-key':crypto.randomUUID()},data});
    const json=await response.json();
    expect(response.ok(),JSON.stringify(json)).toBe(true);
    return json.data;
  }
  const settings=(await (await request.get('/api/v1/admin/fiscal-configurations',{headers})).json()).data;
  if (!settings.issuer?.cnpj) await write('admin/fiscal-configurations',{expected_version:settings.version,
    issuer:{legal_name:'Loja de teste',cnpj:'11222333000181',state_registration:'123456789',state:'SP',tax_regime:'SIMPLES_NACIONAL'}},'PATCH');
  const name='Cliente fiscal '+uniq();
  const contact=await write('contacts',{name,mobile_phone:mobile(),person_type:'PF'});
  const product=await write('catalog/products',{name:'Produto '+uniq(),type:'ACCESSORY',initial_quantity:2,sale_price_cents:'7000'});
  await write('quick-sales',{contact_id:contact.id,items:[{product_id:product.id,quantity:1}],payments:[{method:'PIX',amount_cents:'7000'}]});
  await login(page,'dono@ninebike.local');
  await page.goto('/app/notas');
  await page.getByRole('searchbox',{name:'Buscar nota'}).fill(name);
  await page.getByRole('button',{name:'Buscar',exact:true}).click();
  await page.getByRole('row').filter({hasText:name}).getByRole('link').click();
  await page.getByLabel('Modelo fiscal').click();
  await page.getByRole('option',{name:'NFC-e (modelo 65)'}).click();
  await page.getByLabel('CPF',{exact:true}).fill('52998224725');
  await page.getByLabel('NCM do item 1').fill('87120010');
  await page.getByLabel('CFOP do item 1').fill('5102');
  const save=page.getByRole('button',{name:'Salvar rascunho'});
  await save.click();
  await page.getByRole('button',{name:'Validar'}).click();
  const approve=page.getByRole('button',{name:'Aprovar esta revisão'});
  await approve.click();
  await page.getByRole('button',{name:'Voltar',exact:true}).click();
  await approve.click();
  await page.getByRole('button',{name:'Confirmar aprovação'}).click();
  await expect(page.getByText(/Aprovada por/)).toBeVisible();
  await expect(page.getByText('Não enviada',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Enviar para emissão'})).toHaveCount(0);
  await page.getByLabel(/Informações complementares/).fill('Nova revisão');
  await save.click();
  await expect(page.getByText(/aprovação anterior foi invalidada/)).toBeVisible();
  await expect(approve).toHaveCount(0);
});


test('nota rejeitada mantém modelo e exige nova aprovação para reenviar', async ({page}) => {
  await login(page,'dono@ninebike.local');
  const id=crypto.randomUUID();
  const order_id=crypto.randomUUID();
  const path='/api/v1/fiscal-documents/'+id;
  const draft = {
    id, order_id, order_number:203, version:5, revision:2, origin:'APP_CREATED',
    review_state:'APPROVED', approval_current:true, official_status:'UNKNOWN', provider:'test',
    dispatch:{id:crypto.randomUUID(),mode:'test',status:'rejected',error:'CFOP incompatível'},
    snapshot:{model:'65',issuer:{cnpj:'11222333000181',state:'SP'},recipient:{name:'Compra de teste',person_type:'PF'},
      items:[],payment:[],total_cents:'7000',freight_cents:'0'},
  };
  await page.route('**'+path,route=>route.fulfill({json:{data:draft}}));
  await page.route('**'+path+'/correction',route=>{
    expect(route.request().postDataJSON()).toEqual({expected_version:5});
    Object.assign(draft,{version:6,revision:3,review_state:'DRAFT',approval_current:false,official_status:'NOT_SENT'});
    draft.dispatch.status='correcting';
    return route.fulfill({json:{data:{id,version:6}}});
  });
  await page.goto('/app/notas/'+id);
  await expect(page.getByText('CFOP incompatível')).toBeVisible();
  await page.getByRole('button',{name:'Corrigir nota rejeitada'}).click();
  await expect(page.getByRole('button',{name:'Validar',exact:true})).toBeVisible();
  await expect(page.getByLabel('Modelo fiscal')).toBeDisabled();
  await expect(page.getByRole('button',{name:/Enviar para homologação|Reenviar correção|Registrar nota autorizada/})).toHaveCount(0);
});

test('cadastra um serviço sem estoque e vende na venda rápida', async ({ page }) => {
  const name = `Revisão ${uniq()}`;
  await login(page, 'dono@ninebike.local');
  await page.goto('/app/estoque');
  await page.getByRole('button', { name: 'Novo produto' }).click();
  const dialog = page.getByRole('dialog', { name: 'Novo produto' });
  await dialog.getByLabel('Nome do modelo').fill(name);
  await dialog.getByLabel('Tipo').click();
  await page.getByRole('option', { name: 'Serviço (sem estoque)' }).click();
  await expect(dialog.getByLabel('Quantidade inicial')).toHaveCount(0);
  await dialog.getByLabel('Preço de venda').fill('150,00');
  await dialog.getByRole('button', { name: 'Cadastrar produto' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(page.getByText('Estoque ainda não conferido.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Registrar entrada' })).toHaveCount(0);
  await page.goto('/app/venda-rapida');
  await page.getByRole('button', { name: '+ Cliente novo' }).click();
  await page.getByLabel('Nome', { exact: true }).fill(`Cliente ${uniq()}`);
  await page.getByLabel('Celular', { exact: true }).fill(mobile());
  await page.getByRole('button', { name: 'Cadastrar', exact: true }).click();
  await page.getByLabel('Buscar produto').fill(name);
  await expect(page.getByText('R$ 150,00 · Serviço')).toBeVisible();
  await page.getByRole('button', { name: `Adicionar ${name}` }).click();
  await page.getByLabel(`Quantidade de ${name}`).fill('2');
  await page.getByRole('button', { name: /Confirmar venda de R\$\s300,00/ }).click();
  await expect(page.getByRole('heading', { name: /Pedido #\d+/ })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('300,00');
});
