// SOMENTE LOCAL: popula o banco de desenvolvimento com uma loja fictícia para revisar a interface.
// Equipe entra direto no banco (como o login de desenvolvimento); todo o resto passa pela API real, com as regras de negócio.
// Uso: com `npm run dev` rodando, `node scripts/seed-demo.mjs` (ou `npm run db:reset` antes para começar do zero).
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { SignJWT } from 'jose';

if (process.env.NINEBIKE_ENV === 'production') throw new Error('seed-demo é somente local');
const vars = Object.fromEntries(readFileSync('.dev.vars', 'utf8').split('\n').filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const API = process.env.API_URL ?? 'http://127.0.0.1:8787';
const admin = postgres(vars.DEV_ADMIN_DATABASE_URL, { max: 2, onnotice: () => {} });
const secret = new TextEncoder().encode(vars.DEV_JWT_SECRET);

const [{ n }] = await admin`select count(*)::int as n from crm.contacts`;
if (n > 0 && !process.argv.includes('--force')) {
  console.log(`O banco já tem ${n} contatos. Rode \`npm run db:reset\` antes, ou passe --force.`);
  process.exit(0);
}

// ---------------------------------------------------------------- equipe
const staff = [
  ['Eduardo Almeida', 'eduardo@ninebike.local', 'OWNER'],
  ['Bruno Lima', 'bruno@ninebike.local', 'MANAGER'],
  ['Camila Rocha', 'camila@ninebike.local', 'SELLER'],
  ['Rafael Nunes', 'rafael@ninebike.local', 'SELLER'],
  ['Juliana Prado', 'juliana@ninebike.local', 'SELLER'],
];
const users = {};
for (const [name, email, role] of staff) {
  let [u] = await admin`select id from auth.users where lower(email) = ${email}`;
  if (!u) {
    [u] = await admin`insert into auth.users (email) values (${email}) returning id`;
    await admin`insert into identity.profiles (id, name, email) values (${u.id}, ${name}, ${email})`;
    await admin`insert into identity.user_roles (user_id, role) values (${u.id}, ${role})`;
  }
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ role: 'authenticated', aal: 'aal2', session_id: crypto.randomUUID(), email, amr: [{ method: 'totp', timestamp: now }] })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(u.id).setIssuer('ninebike-local').setAudience('authenticated')
    .setIssuedAt(now).setExpirationTime(now + 3600).sign(secret);
  users[email.split('@')[0]] = { id: u.id, name, token };
}
const sellers = [users.camila, users.rafael, users.juliana];

async function call(who, method, path, body) {
  const headers = { authorization: `Bearer ${who.token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['idempotency-key'] = crypto.randomUUID();
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  const data = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
  return data && typeof data === 'object' && 'data' in data && !('page' in data) ? data.data : data;
}
const owner = users.eduardo;
const soft = async (label, fn) => { try { return await fn(); } catch (e) { console.warn(`  · ${label}: ${e.message}`); return null; } };
const pick = (arr, i) => arr[i % arr.length];
const reais = (v) => String(Math.round(v * 100));
const inDays = (d, h = 10) => { const t = new Date(); t.setUTCDate(t.getUTCDate() + d); t.setUTCHours(h + 3, 0, 0, 0); return t.toISOString().replace(/\.\d{3}Z$/, 'Z'); };
const dateIn = (d) => inDays(d).slice(0, 10);

// ---------------------------------------------------------------- loja, política, comissão
const store = await soft('loja', () => call(owner, 'GET', '/api/v1/store'));
if (store) await soft('loja', () => call(owner, 'PATCH', '/api/v1/admin/store', { expected_version: store.version, trade_name: 'Ninebike Bicicletas Elétricas',
  address_line: 'Av. Brasil · Centro', city_line: 'Uberlândia/MG', instagram: '@ninebike', receipt_footer: 'Obrigado por pedalar com a gente.', paper_width_mm: 80 }));
await soft('política', () => call(owner, 'POST', '/api/v1/admin/policy-versions', { expected_revision: 0, reservation_minutes: 48 * 60, quote_validity_minutes: 7 * 1440, seller_max_discount_bps: 500 }));
await soft('comissão', () => call(owner, 'POST', '/api/v1/admin/staff-commission-rules', { expected_version: 0, default_bps: 300, note: 'Regra de demonstração' }));
console.log('✓ equipe, loja e política');

// ---------------------------------------------------------------- catálogo
// [nome, tipo, marca, categoria, preço, custo, qtd, mín, tamanho, cor, local]
const catalog = [
  ['E-bike Urbana Lumen 350W', 'BIKE', 'Ninebike', 'Urbana', 7990, 5200, 4, 2, 'M', 'Grafite', 'Vitrine A'],
  ['E-bike Urbana Lumen 350W', 'BIKE', 'Ninebike', 'Urbana', 7990, 5200, 2, 1, 'G', 'Areia', 'Vitrine A'],
  ['E-bike Trekking Atlas 500W', 'BIKE', 'Ninebike', 'Trekking', 12900, 8600, 3, 2, 'M', 'Preto fosco', 'Vitrine B'],
  ['E-MTB Sierra Pro 750W', 'BIKE', 'Ninebike', 'Mountain', 18900, 12800, 2, 1, 'G', 'Verde musgo', 'Vitrine B'],
  ['E-bike Dobrável Fold 250W', 'BIKE', 'Ninebike', 'Dobrável', 6490, 4100, 5, 2, 'Único', 'Branco', 'Corredor 1'],
  ['Cargo Bike Mula 500W', 'BIKE', 'Ninebike', 'Cargo', 15400, 10200, 1, 1, 'Único', 'Laranja', 'Depósito'],
  ['Scooter Elétrica Vento S', 'BIKE', 'Ninebike', 'Scooter', 4290, 2700, 6, 3, 'Único', 'Preto', 'Corredor 2'],
  ['E-bike Retrô Bossa 350W', 'BIKE', 'Ninebike', 'Urbana', 8590, 5600, 0, 1, 'M', 'Verde água', 'Vitrine A'],
  ['MTB Aro 29 Trilha 21v', 'BIKE', 'Caloi', 'Mountain', 2890, 1850, 3, 2, '17', 'Vermelho', 'Corredor 3'],
  ['Speed Aro 700 Strada', 'BIKE', 'Oggi', 'Speed', 5990, 3900, 1, 1, '54', 'Prata', 'Corredor 3'],
  ['Infantil Aro 20 Pipa', 'BIKE', 'Caloi', 'Infantil', 990, 610, 4, 2, 'Aro 20', 'Azul', 'Corredor 4'],
  ['Triciclo Elétrico Melhor Idade', 'BIKE', 'Ninebike', 'Triciclo', 9890, 6500, 1, 1, 'Único', 'Vinho', 'Depósito'],
  ['Bateria de lítio 48V 13Ah', 'ACCESSORY', 'Ninebike', 'Baterias', 2490, 1500, 7, 3, null, null, 'Balcão'],
  ['Carregador 48V 2A', 'ACCESSORY', 'Ninebike', 'Baterias', 390, 190, 12, 4, null, null, 'Balcão'],
  ['Capacete Urbano com LED', 'ACCESSORY', 'Absolute', 'Proteção', 289, 150, 9, 4, 'M', 'Preto', 'Parede 1'],
  ['Capacete MTB Ventura', 'ACCESSORY', 'Absolute', 'Proteção', 349, 180, 2, 4, 'G', 'Cinza', 'Parede 1'],
  ['Cadeado U-Lock com cabo', 'ACCESSORY', 'Kryptonite', 'Segurança', 219, 110, 15, 5, null, null, 'Parede 2'],
  ['Farol dianteiro 800 lm', 'ACCESSORY', 'Elleven', 'Iluminação', 159, 72, 20, 6, null, null, 'Balcão'],
  ['Lanterna traseira inteligente', 'ACCESSORY', 'Elleven', 'Iluminação', 119, 55, 3, 6, null, null, 'Balcão'],
  ['Bagageiro traseiro alumínio', 'ACCESSORY', 'Ninebike', 'Transporte', 179, 85, 8, 3, null, null, 'Parede 2'],
  ['Cestinha frontal vime', 'ACCESSORY', 'Ninebike', 'Transporte', 129, 60, 0, 2, null, null, 'Parede 2'],
  ['Pneu 26x2.10 antifuro', 'ACCESSORY', 'Pirelli', 'Peças', 149, 80, 10, 4, null, null, 'Oficina'],
  ['Câmara de ar 26 válvula Schrader', 'ACCESSORY', 'Pirelli', 'Peças', 39, 15, 30, 10, null, null, 'Oficina'],
  ['Pastilha de freio a disco', 'ACCESSORY', 'Shimano', 'Peças', 79, 35, 18, 8, null, null, 'Oficina'],
  ['Retrovisor de guidão', 'ACCESSORY', 'Elleven', 'Acessórios', 69, 28, 11, 4, null, null, 'Balcão'],
  ['Suporte de celular à prova d’água', 'ACCESSORY', 'Elleven', 'Acessórios', 99, 40, 14, 4, null, null, 'Balcão'],
];
const products = [];
let serial = 4810;
for (const [name, type, brand, category, price, cost, qty, min, size, color, location] of catalog) {
  const body = { name: size && type === 'BIKE' ? `${name} · ${size}` : name, type, initial_quantity: qty, sale_price_cents: reais(price), brand, category, minimum_stock: min, location };
  if (qty > 0) body.acquisition_cost_cents = reais(cost);
  if (size) body.size = size;
  if (color) body.color = color;
  if (type === 'BIKE' && qty > 0) body.initial_units = Array.from({ length: qty }, () => ({ serial_number: `NB${serial++}` }));
  const r = await soft(name, () => call(owner, 'POST', '/api/v1/catalog/products', body));
  if (r) products.push({ id: r.id, name: body.name, price, type, qty });
}
console.log(`✓ ${products.length} produtos`);

// ---------------------------------------------------------------- clientes
const first = ['Ana', 'Bruna', 'Carlos', 'Daniela', 'Eduarda', 'Felipe', 'Gabriela', 'Henrique', 'Isabela', 'João', 'Karina', 'Lucas', 'Mariana', 'Nicolas',
  'Olívia', 'Pedro', 'Rafaela', 'Samuel', 'Tatiane', 'Vinícius', 'Larissa', 'Marcelo', 'Patrícia', 'Ricardo', 'Sofia', 'Thiago', 'Vanessa', 'Wesley',
  'Aline', 'Bernardo', 'Cecília', 'Diego', 'Elisa', 'Fábio', 'Giovana', 'Heitor', 'Lívia', 'Matheus', 'Natália', 'Otávio', 'Paula', 'Renan'];
const last = ['Souza', 'Oliveira', 'Santos', 'Pereira', 'Costa', 'Ferreira', 'Rodrigues', 'Almeida', 'Carvalho', 'Gomes', 'Martins', 'Araújo', 'Ribeiro', 'Barbosa', 'Mendes', 'Teixeira'];
const notes = ['Quer trocar o carro por e-bike para ir ao trabalho.', 'Procura algo leve para subir ladeira.', 'Interesse em parcelar no cartão.',
  'Pediu test ride no sábado.', 'Indicação de cliente antigo.', 'Vai usar para entregas.', 'Mora a 8 km do centro.', null, null];
const todayBR = new Date(Date.now() - 3 * 3600e3);
const contacts = [];
for (let i = 0; i < first.length; i++) {
  const name = `${first[i]} ${pick(last, i * 7 + 3)}`;
  const body = { name, person_type: 'PF', mobile_phone:`(34) 9${String(81000000 + i * 137531).slice(0, 4)}-${String(1000 + i * 211).slice(-4)}` };
  if (i % 3 === 0) body.email = `${first[i].normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()}.${i}@exemplo.com.br`;
  if (pick(notes, i)) body.notes = pick(notes, i);
  if (i % 5 === 0 || i < 3) body.birthday = i < 3 ? { day: todayBR.getUTCDate(), month: todayBR.getUTCMonth() + 1 } : { day: 1 + (i % 28), month: 1 + (i % 12) };
  const r = await soft(name, () => call(pick(sellers, i), 'POST', '/api/v1/contacts', body));
  if (r) contacts.push({ id: r.id, name, seller: pick(sellers, i), opp: r.opportunity_id ?? null });
}
console.log(`✓ ${contacts.length} clientes`);

// ---------------------------------------------------------------- negociações espalhadas pelas etapas
const stages = await call(owner, 'GET', '/api/v1/pipeline-stages?limit=100');
const byName = Object.fromEntries(stages.map((s) => [s.name, s]));
const plan = ['Novo', 'Novo', 'Novo', 'Contato', 'Contato', 'Contato', 'Contato', 'Qualificação', 'Qualificação', 'Qualificação', 'Proposta', 'Proposta', 'Proposta',
  'Negociação', 'Negociação', 'Aguardando pagamento', 'Ganho', 'Ganho', 'Ganho', 'Perdido', 'Perdido', 'Novo', 'Contato', 'Proposta', 'Qualificação', 'Negociação', 'Novo', 'Contato'];
const tagsBy = [['Urbana'], ['Test ride'], ['Cartão 10x'], ['Indicação'], ['Mountain', 'Test ride'], ['Entrega'], [], ['Cargo'], ['Retorno']];
const bikes = products.filter((p) => p.type === 'BIKE');
const activityText = ['Cliente pediu fotos da cor grafite.', 'Ligou perguntando sobre autonomia da bateria.', 'Agendou test ride para sábado às 10h.',
  'Enviada simulação de parcelamento.', 'Aguardando aprovação do cartão.', 'Quer comparar com a dobrável.'];
let oppCount = 0;
const opps = [];
for (let i = 0; i < Math.min(plan.length, contacts.length); i++) {
  const c = contacts[i];
  const bike = pick(bikes, i * 3 + 1);
  const opp = c.opp ? await soft('opp', () => call(owner, 'GET', `/api/v1/opportunities/${c.opp}`))
    : await soft('opp', () => call(c.seller, 'POST', '/api/v1/opportunities', { contact_id: c.id }).then((r) => call(owner, 'GET', `/api/v1/opportunities/${r.id}`)));
  if (!opp) continue;
  const patched = await soft('opp patch', () => call(owner, 'PATCH', `/api/v1/opportunities/${opp.id}`, {
    expected_version: opp.version, title: bike.name.split(' · ')[0], interest_product_id: bike.id,
    expected_value_cents: reais(bike.price), expected_purchase_date: dateIn(3 + (i % 20)), tags: pick(tagsBy, i),
  }));
  if (i % 2 === 0) await soft('atividade', () => call(c.seller, 'POST', `/api/v1/opportunities/${opp.id}/activities`, {
    kind: i % 4 === 0 ? 'TASK' : 'CALL', body: pick(activityText, i), due_at: i % 4 === 0 ? inDays((i % 5) - 1, 9 + (i % 8)) : null }));
  opps.push({ id: opp.id, target: plan[i], version: patched?.version ?? opp.version + 1 });
  oppCount++;
}
// Move em ordem para respeitar as versões das colunas.
for (const o of opps) {
  if (o.target === 'Novo') continue;
  const fresh = await call(owner, 'GET', '/api/v1/pipeline-stages?limit=100');
  const from = fresh.find((s) => s.cards.some((c) => c.id === o.id));
  const card = from?.cards.find((c) => c.id === o.id);
  const to = fresh.find((s) => s.name === o.target);
  if (!from || !card || !to) continue;
  await soft(`mover ${o.target}`, () => call(owner, 'POST', `/api/v1/opportunities/${o.id}/moves`, {
    expected_version: card.version, stage_id: to.id, expected_stage_version: to.version,
    expected_source_cards_version: from.cards_version, expected_target_cards_version: to.cards_version,
    ...(to.kind === 'LOST' ? { loss_reason: pick(['Comprou em outra loja', 'Achou caro, vai esperar promoção'], oppCount++) } : {}),
  }));
}
// Metade das negociações abertas "esfria" alguns dias para a lista de retomada ter clientes reais.
await soft('esfriar', () => admin`
  with cold as (select o.id, 2 + (abs(hashtext(o.id::text)) % 12) as d from crm.opportunities o
    join crm.pipeline_stages s on s.id = o.stage_id and s.kind = 'OPEN' where abs(hashtext(o.id::text)) % 2 = 0)
  , a as (update crm.activities x set created_at = x.created_at - make_interval(days => cold.d) from cold where x.opportunity_id = cold.id)
  update crm.opportunities o set updated_at = o.updated_at - make_interval(days => cold.d) from cold where o.id = cold.id`);
console.log(`✓ ${opps.length} negociações`);

// ---------------------------------------------------------------- caixa e vendas de balcão
await soft('caixa', () => call(users.bruno, 'POST', '/api/v1/cash/open', { opening_cents: reais(250) }));
const accessories = products.filter((p) => p.type === 'ACCESSORY' && p.qty > 2);
const methods = ['PIX', 'CREDIT', 'DEBIT', 'CASH', 'PIX', 'CREDIT'];
let sales = 0;
for (let i = 0; i < 14; i++) {
  const c = contacts[(i * 5 + 2) % contacts.length];
  const items = [];
  if (i % 3 === 0) {
    const bike = bikes.filter((b) => b.qty > 1)[i % 5];
    if (bike) {
      const detail = await call(owner, 'GET', `/api/v1/catalog/products/${bike.id}`);
      const unit = detail.units?.find((u) => u.state === 'IN_STOCK');
      if (unit) items.push({ product_id: bike.id, unit_id: unit.id, quantity: 1 });
    }
  }
  items.push({ product_id: pick(accessories, i).id, quantity: 1 + (i % 2) });
  if (i % 2) items.push({ product_id: pick(accessories, i + 4).id, quantity: 1 });
  const total = items.reduce((a, it) => a + products.find((p) => p.id === it.product_id).price * it.quantity, 0);
  const method = pick(methods, i);
  const r = await soft('venda', () => call(c.seller, 'POST', '/api/v1/quick-sales', { contact_id: c.id, items,
    payments: [{ method, amount_cents: reais(total), received: i % 6 !== 5, ...(method === 'CREDIT' ? { installments: 1 + (i % 10) } : {}) }] }));
  if (r) sales++;
}
await soft('sangria', () => call(users.bruno, 'POST', '/api/v1/cash/entries', { direction: 'OUT', kind: 'EXPENSE', method: 'CASH', amount_cents: reais(42.5), description: 'Café e água da loja' }));
console.log(`✓ ${sales} vendas de balcão e caixa aberto`);

// Espalha as vendas pelo mês e pelo mês anterior para a visão geral ter comparação (somente datas de demonstração).
await soft('datas', async () => {
  const cols = await admin`select column_name from information_schema.columns where table_schema = 'sales' and table_name = 'orders' and data_type like 'timestamp%'`;
  const names = cols.map((c) => c.column_name).filter((c) => /created|confirmed/.test(c));
  const orders = await admin`select id from sales.orders order by id`;
  for (const [i, o] of orders.entries()) {
    const back = i < 4 ? 32 + i * 3 : i % 7;
    for (const col of names) await admin.unsafe(`update sales.orders set ${col} = ${col} - interval '${back} days' where id = $1`, [o.id]);
  }
});

// ---------------------------------------------------------------- fornecedores, despesas e rascunhos de nota
const suppliers = [];
for (const [name, trade_name, email] of [['Distribuidora Pedal Forte Ltda', 'Pedal Forte', 'vendas@pedalforte.example'],
  ['Baterias Volt Sul Ltda', 'Volt Sul', 'comercial@voltsul.example'], ['Imobiliária Centro', 'Imobiliária Centro', 'aluguel@imobcentro.example']]) {
  const r = await soft('fornecedor', () => call(owner, 'POST', '/api/v1/suppliers', { name, person_type: 'PJ', trade_name, email }));
  if (r) suppliers.push(r.id ?? r.contact_id);
}
const cats = (await soft('categorias', () => call(owner, 'GET', '/api/v1/expense-categories'))) ?? [];
const cat = (re) => (cats.find((c) => re.test(c.name)) ?? cats[0])?.id;
const month = dateIn(0).slice(0, 8) + '01';
const expenses = [['Aluguel da loja', /aluguel|ocupa/i, 4800, 5, suppliers[2]], ['Energia elétrica', /energia|utilid|conta/i, 690, -2, null],
  ['Internet e telefone', /internet|telefon|utilid/i, 219, 8, null], ['Compra de baterias 48V', /mercad|estoque|compra/i, 7500, 12, suppliers[1]],
  ['Contador', /contab|servi/i, 950, 15, null], ['Anúncios no Instagram', /market|public|anún/i, 1200, -5, null]];
let paid = 0;
for (const [i, [description, re, value, due, supplier]] of expenses.entries()) {
  const id = cat(re);
  if (!id) break;
  const e = await soft('despesa', () => call(owner, 'POST', '/api/v1/expenses', { description, category_id: id, amount_cents: reais(value), competence_month: month,
    due_date: dateIn(due), ...(supplier ? { supplier_contact_id: supplier } : {}) }));
  const exp = Array.isArray(e) ? e[0] : e;
  if (exp && i % 3 === 1) {
    const full = (await call(owner, 'GET', '/api/v1/expenses?status=')).find((x) => x.description === description);
    if (full && await soft('pagamento', () => call(owner, 'POST', `/api/v1/expenses/${full.id}/payments`, { expected_version: full.version, amount_cents: reais(value), paid_on: dateIn(-1), method: 'PIX' }))) paid++;
  }
}
const someOrders = await admin`select id from sales.orders order by id limit 3`;
let drafts = 0;
for (const o of someOrders) if (await soft('nota', () => call(owner, 'POST', '/api/v1/fiscal-documents', { order_id: o.id, model: '65' }))) drafts++;
console.log(`✓ ${suppliers.length} fornecedores, ${expenses.length} despesas (${paid} pagas), ${drafts} rascunhos de nota`);

// ---------------------------------------------------------------- sinais do WhatsApp e visitas (via cliente de agente)
const crm = await soft('crm', () => call(owner, 'GET', '/api/v1/crm/settings'));
if (crm) await soft('responsável por leads', () => call(owner, 'PATCH', '/api/v1/crm/settings', { expected_version: crm.version, default_lead_owner_id: users.camila.id }));
const agent = await soft('agente', () => call(owner, 'POST', '/api/v1/admin/agent-clients', { name: 'Atendimento WhatsApp (demo)', scopes: ['catalog.read', 'customers.read', 'leads.write', 'visits.write', 'payments.write'] }));
const agentKey = agent?.token;
if (agentKey) {
  const ag = { token: agentKey };
  const signals = [['Marcos Vieira', '(34) 99812-4410', 'PURCHASE_INTENT', 'Quer a Atlas 500W, pergunta se dá para buscar amanhã.', 'E-bike Trekking Atlas', 12900],
    ['Helena Duarte', '(34) 99733-1180', 'VISIT_INTENT', 'Vai passar na loja sábado para test ride.', 'E-bike Urbana Lumen', 8000],
    ['Caio Fernandes', '(34) 99644-7720', 'PURCHASE_INTENT', 'Perguntou preço da bateria 48V e se tem instalação.', 'Bateria 48V', 2490],
    ['Priscila Moura', '(34) 99158-3302', 'VISIT_INTENT', 'Quer ver a cargo bike para entregas da padaria.', 'Cargo Bike Mula', 15400]];
  for (const [name, phone, kind, note, product_interest, budget] of signals) {
    await soft('sinal', () => call(ag, 'POST', '/agent/v1/lead-signals', { event_id: crypto.randomUUID(), mobile_phone: phone, name, kind, occurred_at: inDays(-1, 15), note, product_interest, budget_cents: reais(budget) }));
  }
  for (const [i, [name, phone]] of signals.entries()) {
    await soft('visita', () => call(ag, 'POST', '/agent/v1/visits', { event_id: crypto.randomUUID(), mobile_phone: phone, name, scheduled_at: inDays(i % 3, 11 + i), note: 'Agendado pelo atendimento do WhatsApp' }));
  }
  console.log('✓ sinais do WhatsApp e visitas');
} else console.warn('  · cliente de agente sem chave na resposta; sinais do WhatsApp não criados');

await admin.end();
console.log(`\nPronto. Entre em http://localhost:5173/app/entrar com eduardo@ninebike.local (proprietário),\nbruno@ninebike.local (gerente) ou camila@ / rafael@ / juliana@ninebike.local (vendedores).`);
