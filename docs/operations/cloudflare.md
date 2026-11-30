# Cloudflare Workers (plano grátis) + Supabase + backup diário

O plano grátis do Cloudflare Workers permite uso comercial e roda a rotina automática a cada 5 minutos. O sistema já vem preparado: `src/worker.ts` atende API e telas, e `wrangler.jsonc` traz o ambiente `production`.

## 1. Criar o Worker ligado ao GitHub (uma vez)

1. Crie uma conta grátis em **dash.cloudflare.com**.
2. Vá em **Workers & Pages → Create → Import a repository** e conecte o GitHub.
3. Escolha `vexysoftware/ninebike`, branch `main`.
4. Preencha os campos:
   - **Build command:** `npm ci && npm run build:cloudflare`
   - **Deploy command:** `npx wrangler deploy --env production`
5. Em **Settings → Variables and Secrets**, crie estes valores. Marque como **Secret** tudo o que não é público.

   | Nome | Onde pegar |
   | --- | --- |
   | `POSTGRES_URL` (Secret) | Supabase → **Connect** → *Transaction pooler* (porta 6543). Use o mesmo valor que está na Vercel. |
   | `NINEBIKE_API_DB_PASSWORD` (Secret) | A mesma senha usada na Vercel. |
   | `SUPABASE_JWT_SECRET` (Secret) | Supabase → Settings → JWT, ou o valor que está na Vercel. |
   | `SUPABASE_SERVICE_ROLE_KEY` (Secret) | Supabase → Settings → API Keys. Usado para convites e fotos. |

6. Em **Settings → Build → Build variables**, crie estes valores:

   | Nome | Valor |
   | --- | --- |
   | `VITE_SUPABASE_URL` | `https://jsmafmdypncntufapjrn.supabase.co` |
   | `VITE_SUPABASE_ANON_KEY` | Supabase → API Keys → *anon/publishable*. É um valor público. |
   | `POSTGRES_URL_NON_POOLING` (Secret) | Supabase → Connect → *Direct* ou *Session pooler* (5432). Usado para aplicar as migrations no build. |
   | `NINEBIKE_API_DB_PASSWORD` (Secret) | A mesma senha do item 5. |

7. Clique em **Deploy**. O endereço será `https://ninebike.<sua-conta>.workers.dev`.
8. Abra `/health` nesse endereço. Precisa aparecer `"platform": "cloudflare"` e `"db": "ok"`.
9. No Supabase, em **Authentication → URL Configuration**, coloque esse endereço em **Site URL** e em **Redirect URLs** (`…/app`).
10. Depois que estiver funcionando, desligue o projeto na Vercel ou deixe-o só como reserva.

Opcional: para usar um domínio próprio (ex.: `sistema.ninebike.com.br`), vá em **Settings → Domains & Routes** do Worker.

## 2. Limites do plano grátis

- **Requisições:** 100 mil por dia. Uma loja usa muito menos.
- **CPU:** 10 ms por requisição. O sistema passa a maior parte do tempo esperando o banco, e essa espera não conta. Se aparecer o erro 1102 com frequência, avalie o plano pago (US$ 5/mês).
- **Supabase grátis:** o projeto pausa só depois de 7 dias sem nenhum uso. Não tem backup automático; por isso existe o item 3.

## 3. Backup diário gratuito (GitHub Actions)

O arquivo `.github/workflows/backup.yml` roda todo dia às 03:17 (horário de São Paulo). Ele:
1. faz o dump do banco;
2. **criptografa** o dump (AES-256), porque o banco tem dados de clientes;
3. guarda o arquivo por 90 dias na aba **Actions** do GitHub.

**Configurar:** no GitHub, vá em **Settings → Secrets and variables → Actions → New repository secret** e crie:
- `SUPABASE_DB_URL`: Supabase → Connect → **Session pooler** (porta 5432), com a senha do banco.
- `BACKUP_PASSPHRASE`: uma senha longa. **Guarde essa senha fora do GitHub.** Sem ela, o backup não abre.

**Testar:** vá em **Actions → backup-banco → Run workflow**. Ao terminar, o arquivo `backup-ninebike` aparece em *Artifacts*.

**Restaurar** (num projeto Supabase novo ou vazio), com o PostgreSQL 17 instalado:

```bash
gpg -d ninebike-AAAA-MM-DD.tar.gpg > b.tar && tar -xf b.tar
```

```bash
pg_restore -d "<conexão>" --data-only --disable-triggers auth-users.dump
```

```bash
pg_restore -d "<conexão>" --no-owner migrations.dump
```

```bash
pg_restore -d "<conexão>" --no-owner ninebike.dump
```

Depois, faça o redeploy do Worker para religar o papel `ninebike_api`.
