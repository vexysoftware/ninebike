// T11 (FIS): rascunho → validação → revisão → aprovação humana sobre o hash; mudança invalida; envio bloqueado.
import { beforeAll, describe, expect, it } from 'vitest';
import { Corvo, corvoFromEnv } from '../../src/adapters/providers/corvo';
import { admin, makeApp, call, makeUser, randomCpf, randomMobile, token, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser;
const today = new Date().toISOString().slice(0, 10);

async function order(u: TestUser) {
  const c = (await call('POST', '/api/v1/contacts', { user: u, body: { name: 'Cliente Fiscal', mobile_phone: randomMobile(), person_type: 'PF' } })).body.data.id;
  const p = (await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: `Bike F ${Math.random()}`, initial_quantity: 1, sale_price_cents: '800000' } })).body.data.id;
  const q = (await call('POST', '/api/v1/quotes', { user: u, body: { contact_id: c, items: [{ product_id: p, quantity: 1 }] } })).body.data.id;
  await call('POST', '/api/v1/reservations', { user: u, body: { quote_id: q, quote_version: 1 } });
  const order = (await call('POST', '/api/v1/orders', { user: u, body: { quote_id: q, quote_version: 1, allocations: [{ mode: 'PIX', principal_cents: '800000', due_date: today }] } })).body.data.id as string;
  const [draft] = await admin`select id from fiscal.fiscal_documents where order_id = ${order}`;
  expect(draft?.id).toBeTruthy();
  return { order, draft: draft.id as string };
}

beforeAll(async () => {
  owner = await makeUser('OWNER'); seller = await makeUser('SELLER');
  const [{ n }] = await admin`select count(*)::int n from identity.commercial_policies`;
  if (n === 0) await call('POST', '/api/v1/admin/policy-versions', { user: owner, body: { expected_revision: 0, reservation_minutes: 120, quote_validity_minutes: 2880, seller_max_discount_bps: 500 } });
  const [s] = await admin`select version from fiscal.settings`;
  await call('PATCH', '/api/v1/admin/fiscal-configurations', { user: owner, body: { expected_version: s.version, issuer: { legal_name: 'Ninebike Teste Ltda', cnpj: '11.222.333/0001-81', state: 'sp', tax_regime: 'SIMPLES_NACIONAL' } } });
});

describe('preparo fiscal com aprovação humana', () => {
  it('gera um rascunho fiscal na venda rápida e preserva o mesmo documento no reenvio', async () => {
    const contact_id = (await call('POST', '/api/v1/contacts', { user: seller,
      body: { name: 'Cliente de balcão', mobile_phone: randomMobile() } })).body.data.id;
    const product_id = (await call('POST', '/api/v1/catalog/products', { user: owner,
      body: { name: 'Acessório de balcão', type: 'ACCESSORY', initial_quantity: 2, sale_price_cents: '7000' } })).body.data.id;
    const opts = { user: seller, key: crypto.randomUUID(), body: { contact_id, items: [{ product_id, quantity: 1 }],
      payments: [{ method: 'PIX', amount_cents: '7000' }] } };
    const sale = await call('POST', '/api/v1/quick-sales', opts);
    expect(sale.status).toBe(201);
    const retry = await call('POST', '/api/v1/quick-sales', opts);
    expect(retry.body.data.id).toBe(sale.body.data.id);
    const rows = await admin`select id, review_state, official_status, approved_by
      from fiscal.fiscal_documents where order_id = ${sale.body.data.id}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ review_state: 'DRAFT', official_status: 'NOT_SENT', approved_by: null });
    const doc = (await call('GET', `/api/v1/fiscal-documents/${rows[0].id}`, { user: seller })).body.data;
    expect(doc.snapshot).toMatchObject({ total_cents: '7000', recipient: { name: 'Cliente de balcão' },
      items: [{ description: 'Acessório de balcão', total_cents: '7000' }], payment: [{ mode: 'PIX', principal_cents: '7000' }] });
  });

  it('fluxo completo; nada é transmitido', async () => {
    const { order: o, draft: id } = await order(seller);
    expect((await call('POST', '/api/v1/fiscal-documents', { user: seller, body: { order_id: o } })).status).toBe(409);
    let doc = (await call('GET', `/api/v1/fiscal-documents/${id}`, { user: seller })).body.data;
    expect(doc).toMatchObject({ review_state: 'DRAFT', official_status: 'NOT_SENT', snapshot: { model: '55', total_cents: '800000' } });
    let v = await call('POST', `/api/v1/fiscal-documents/${id}/validations`, { user: seller, body: { expected_version: doc.version } });
    expect(v.body.data.validation.ok).toBe(false);
    expect(v.body.data.validation.issues.map((i: any) => i.field)).toEqual(expect.arrayContaining(['recipient.cpf', 'recipient.address', 'items[0].ncm', 'items[0].cfop']));
    doc = (await call('GET', `/api/v1/fiscal-documents/${id}`, { user: seller })).body.data;
    const patch = await call('PATCH', `/api/v1/fiscal-documents/${id}/draft`, { user: seller, body: { expected_version: doc.version,
      recipient: { cpf: randomCpf(), address: { street: 'Rua A', number: '10', district: 'Centro', city: 'São Paulo', state: 'sp', postal_code: '01001-000' } },
      items: [{ position: 0, ncm: '8712.00.10', cfop: '5102' }] } });
    expect(patch.status).toBe(200);
    v = await call('POST', `/api/v1/fiscal-documents/${id}/validations`, { user: seller, body: { expected_version: patch.body.data.version } });
    expect(v.body.data.validation).toMatchObject({ ok: true });
    doc = (await call('GET', `/api/v1/fiscal-documents/${id}`, { user: owner })).body.data;
    expect(doc.review_state).toBe('READY_FOR_REVIEW');

    // a equipe precisa de confirmação recente; hash diferente não aprova
    expect((await call('POST', `/api/v1/fiscal-documents/${id}/approvals`, { token: seller.tokenNoMfa, body: { expected_version: doc.version, snapshot_hash: doc.snapshot_hash } })).body.code).toBe('MFA_RECENCY_REQUIRED');
    expect((await call('POST', `/api/v1/fiscal-documents/${id}/approvals`, { token: owner.tokenNoMfa, body: { expected_version: doc.version, snapshot_hash: doc.snapshot_hash } })).body.code).toBe('MFA_RECENCY_REQUIRED');
    expect((await call('POST', `/api/v1/fiscal-documents/${id}/approvals`, { user: owner, body: { expected_version: doc.version, snapshot_hash: 'a'.repeat(64) } })).status).toBe(409);
    const ap = await call('POST', `/api/v1/fiscal-documents/${id}/approvals`, { user: seller, body: { expected_version: doc.version, snapshot_hash: doc.snapshot_hash } });
    expect(ap.status).toBe(200);
    const [ord] = await admin`select fiscal_state from sales.orders where id = ${o}`;
    expect(ord.fiscal_state).toBe('APPROVED_INTERNALLY');

    // envio: indisponível (sem provedor homologado)
    expect((await call('POST', `/api/v1/fiscal-documents/${id}/submit`, { user: owner, body: {} })).status).toBe(503);
    doc = (await call('GET', `/api/v1/fiscal-documents/${id}`, { user: owner })).body.data;
    expect(doc.official_status).toBe('NOT_SENT');

    // mudança depois da aprovação invalida a aprovação
    const changed = await call('PATCH', `/api/v1/fiscal-documents/${id}/draft`, { user: owner, body: { expected_version: doc.version, model: '65' } });
    expect(changed.status).toBe(200);
    doc = (await call('GET', `/api/v1/fiscal-documents/${id}`, { user: owner })).body.data;
    expect(doc).toMatchObject({ model: '65', review_state: 'DRAFT', approval_current: false, snapshot: { model: '65' } });
    const validated = await call('POST', `/api/v1/fiscal-documents/${id}/validations`, { user: owner, body: { expected_version: doc.version } });
    expect(validated.body.data.validation.ok).toBe(true);
    doc = (await call('GET', `/api/v1/fiscal-documents/${id}`, { user: owner })).body.data;
    const sale = (await call('GET', `/api/v1/orders/${o}`, { user: owner })).body.data;
    expect((await call('POST', `/api/v1/orders/${o}/cancellations`, { user: owner,
      body: { expected_version: sale.version, reason: 'Cliente desistiu' } })).status).toBe(200);
    const cancelled = await call('POST', `/api/v1/fiscal-documents/${id}/approvals`, { user: owner,
      body: { expected_version: doc.version, snapshot_hash: doc.snapshot_hash } });
    expect(cancelled.status).toBe(422);
    expect(cancelled.body.details.reason).toBe('order_cancelled');
  });

  it('evidência da nota autorizada no emissor atual; chave repetida negada', async () => {
    const a = await order(owner); const b = await order(owner);
    const da = a.draft;
    const db = b.draft;
    const key = '3526' + String(Date.now()).padStart(40, '0').slice(-40);
    expect((await call('POST', `/api/v1/fiscal-documents/${da}/external-evidence`, { user: owner, body: { expected_version: 1, access_key: key, number: '123', series: '1' } })).status).toBe(200);
    expect((await call('POST', `/api/v1/fiscal-documents/${db}/external-evidence`, { user: owner, body: { expected_version: 1, access_key: key } })).status).toBe(422);
    expect((await call('POST', `/api/v1/fiscal-documents/${da}/external-evidence`, { user: seller, body: { expected_version: 2, access_key: key } })).status).toBe(403);
    const [ord] = await admin`select fiscal_state from sales.orders where id = ${a.order}`;
    expect(ord.fiscal_state).toBe('AUTHORIZED_EXTERNAL');
  });

  it('vendedora abre o rascunho de venda da loja', async () => {
    const { order: o } = await order(owner);
    const [doc] = await admin`select id from fiscal.fiscal_documents where order_id = ${o}`;
    expect((await call('GET', `/api/v1/fiscal-documents/${doc.id}`, { user: seller })).status).toBe(200);
  });
});

describe('emissão assistida', () => {
  it('exige ambiente e chave compatíveis e mantém testes fora de produção', () => {
    const env = { ENVIRONMENT:'production', CORVO_API_KEY:'corvo_test_' + 'b'.repeat(40), CORVO_COMPANY_ID:crypto.randomUUID(), CORVO_MODE:'test' };
    expect(corvoFromEnv(env)).toBeUndefined();
    expect(corvoFromEnv({...env, ENVIRONMENT:'staging'})?.mode).toBe('test');
    expect(corvoFromEnv({...env, ENVIRONMENT:'staging', CORVO_MODE:'live'})).toBeUndefined();
  });

  it.each(['live','test'] as const)('uma aprovação, uma transmissão, consulta e arquivo (%s simulado)', async mode => {
    const manager = await makeUser('MANAGER');
    const [config] = await admin`select issuer,version from fiscal.settings`;
    const settings = { expected_version: config.version, issuer: { ...config.issuer, state_registration:'123456789' } };
    expect((await call('PATCH','/api/v1/admin/fiscal-configurations',{user:seller,body:settings})).status).toBe(403);
    expect((await call('PATCH','/api/v1/admin/fiscal-configurations',{user:owner,body:settings})).status).toBe(200);
    const {draft:id, order:sale} = await order(owner);
    const path = '/api/v1/fiscal-documents/' + id;
    const company = crypto.randomUUID(), external = crypto.randomUUID();
    const key = '3526121122233300018155001' + (mode === 'live' ? '1' : '2').repeat(19);
    const sent: string[] = [];
    let cancelled=false;
    let corrections=0;
    const fake: typeof fetch = async (url,init) => {
      const json = (data:unknown) => Response.json({data});
      const endpoint = String(url).split('/v1/')[1];
      if (endpoint === 'companies/' + company) return json({ id:company, taxId:'11222333000181' });
      if (endpoint === 'invoices/validate') return json({ valid:true });
      if (endpoint === 'invoices') {
        const data = JSON.parse(String(init?.body));
        expect(data).toMatchObject({type:'nfe',companyId:company,sendEmail:false,recipient:{address:{cityCode:'3550308'}},
          payments:[{tPag:'17',amount:8000}],items:[{unitPrice:8000,quantity:1,ncm:'87120010'}]});
        sent.push(new Headers(init?.headers).get('Idempotency-Key')!);
        if(mode==='test') throw Error('Simula perda de resposta após registrar no emissor');
        return json({ type:'nfe',id:external,status:'queued' });
      }
      if (endpoint.startsWith('invoices?')) return json([{id:external}]);
      if (endpoint === 'invoices/' + external+'/cancel') {cancelled=true;return json({status:'cancelling'});}
      if (endpoint === 'invoices/' + external && init?.method==='PUT') {
        expect(JSON.parse(String(init.body)).items[0].cfop).toBe('5101');
        corrections++;
        return json({id:external,status:'queued'});
      }
      if (endpoint === 'invoices/' + external && mode==='live' && !corrections)
        return json({type:'nfe',id:external,environment:mode,companyId:company,externalId:id,status:'rejected',xMotivo:'Verifique o CFOP'});
      if (endpoint === 'invoices/' + external) return json({type:'nfe',id:external,environment:mode,companyId:company,externalId:id,
        status:cancelled?'cancelled':'authorized',accessKey:key,number:1,series:1,protocol:'12345678',documentsReady:true,authorizedAt:new Date().toISOString()});
      if (endpoint === 'invoices/' + external + '/xml') return new Response('<test/>',{headers:{'Content-Type':'application/xml'}});
      throw Error('Unexpected URL');
    };
    const handler = makeApp({corvo:new Corvo(mode,company,'fake',fake)});
    const read = async () => (await call('GET',path,{user:seller,handler})).body.data;
    let doc = await read();
    const action = (name:string, user:TestUser = seller) => call('POST',path+'/'+name,{user,handler,
      body:{expected_version:doc.version,snapshot_hash:doc.snapshot_hash}});
    expect((await action('submit')).status).toBe(422);
    const updated = await call('PATCH',path+'/draft',{user:seller,body:{expected_version:doc.version,
      recipient:{cpf:randomCpf(),ie_indicator:'9',city_code:'3550308',address:{street:'Rua A',number:'1',district:'Centro',city:'São Paulo',state:'SP',postal_code:'01001000'}},
      items:[{position:0,ncm:'87120010',cfop:'5102'}]}});
    expect(updated.status).toBe(200);
    await call('POST',path+'/validations',{user:seller,body:{expected_version:updated.body.data.version}});
    doc=await read();
    expect((await action('approvals',mode==='live'?seller:manager)).status).toBe(200);
    doc=await read();
    expect(doc).toMatchObject({approval_current:true,official_status:'NOT_SENT',dispatch:null});
    expect(sent).toHaveLength(0);
    const results=await Promise.all([action('submit'),action('submit')]);
    expect(results.map(r=>r.status).sort()).toEqual(mode==='test'?[409,503]:[200,409]);
    expect(sent).toEqual(['ninebike-'+id+'-'+doc.revision+'-'+doc.snapshot_hash]);
    doc=await read();
    expect(doc.dispatch.status).toBe(mode==='test'?'reserved':'queued');
    expect((await action('submit')).status).toBe(409);
    expect((await call('PATCH',path+'/draft',{user:owner,body:{expected_version:doc.version,model:'65'}})).status).toBe(422);
    const [o]=await admin`select version from sales.orders where id=${sale}`;
    expect((await call('POST','/api/v1/orders/'+sale+'/cancellations',{user:owner,body:{expected_version:o.version,reason:'teste de bloqueio'}})).body.details.reason).toBe('fiscal_in_progress');
    expect((await call('GET',path+'/xml',{user:seller,handler})).status).toBe(404);
    expect((await action('refresh')).status).toBe(200);
    doc=await read();
    if (mode==='live') {
      expect(doc.dispatch.status).toBe('rejected');
      expect((await action('submit')).status).toBe(409);
      const correct=await call('POST',path+'/correction',{user:seller,handler,body:{expected_version:doc.version}});
      expect(correct.status).toBe(200);
      doc=await read();
      expect(doc).toMatchObject({review_state:'DRAFT',approval_current:false,dispatch:{id:external,status:'correcting'}});
      expect((await action('submit')).status).toBe(422);
      expect((await call('PATCH',path+'/draft',{user:seller,body:{expected_version:doc.version,model:'65'}})).status).toBe(422);
      const edit=await call('PATCH',path+'/draft',{user:seller,body:{expected_version:doc.version,items:[{position:0,cfop:'5101'}]}});
      expect(edit.status).toBe(200);
      await call('POST',path+'/validations',{user:seller,body:{expected_version:edit.body.data.version}});
      doc=await read();
      expect((await action('approvals')).status).toBe(200);
      doc=await read();
      expect((await action('refresh')).status).toBe(422);
      expect((await action('submit')).status).toBe(200);
      expect(corrections).toBe(1);
      doc=await read();
      expect(doc.dispatch.id).toBe(external);
      expect((await action('refresh')).status).toBe(200);
      doc=await read();
    }
    expect(doc.official_status).toBe(mode==='live'?'AUTHORIZED':'UNKNOWN');
    expect(doc.access_key).toBe(mode==='live'?key:null);
    expect(doc.dispatch.files).toBe(true);
    expect(sent).toHaveLength(1);
    const file=await handler(new Request('http://localhost'+path+'/xml',{headers:{authorization:'Bearer '+seller.token}}));
    expect(await file.text()).toBe('<test/>');
    const cancel = (user:TestUser)=>call('POST',path+'/cancel',{user,handler,body:{expected_version:doc.version,snapshot_hash:doc.snapshot_hash,justification:'Cancelamento de teste do pedido'}});
    expect((await cancel(seller)).status).toBe(403);
    expect(cancelled).toBe(false);
    expect((await cancel(owner)).status).toBe(202);
    doc=await read();
    expect(doc.dispatch.status).toBe('cancelling');
    expect((await action('refresh')).status).toBe(200);
    expect((await read()).official_status).toBe('CANCELLED');
    const list=await call('GET','/api/v1/fiscal-documents?q='+doc.order_number+'&limit=51',{user:seller});
    expect(list.body.data).toContainEqual(expect.objectContaining({id,customer_name:'Cliente Fiscal',total_cents:'800000'}));
  }, 60000);
});
