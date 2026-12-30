<div align="center">

# 🩺 FisMovie — API Backend (`api-fisio`)

**API REST multi-tenant para gestão clínica, avaliações fisioterapêuticas, relatórios com IA e faturamento SaaS.**

![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.0.0-339933?logo=node.js&logoColor=white)
![AdonisJS](https://img.shields.io/badge/AdonisJS-v7-5A45FF?logo=adonisjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)
![SQLite / PostgreSQL](https://img.shields.io/badge/Database-SQLite%20%7C%20PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-green)

[Frontend (`sistema-fisio`)](https://github.com/MateusKrPitta/sistema-fisio) · [Funcionalidades](#-funcionalidades) · [Instalação](#-como-executar-localmente) · [Variáveis de Ambiente](#-variáveis-de-ambiente) · [Rotas da API](#-principais-rotas-da-api)

</div>

---

## 📋 Sobre o Projeto

A **`api-fisio`** é o backend oficial do **FisMovie**, construído com **AdonisJS 7** e **TypeScript**. Ela fornece toda a camada de negócio, autenticação, isolamento multi-tenant por clínica, geração de laudos clínicos assistidos por Inteligência Artificial e cobrança de assinaturas integrada ao Mercado Pago.

---

## ✨ Funcionalidades

- **🏢 Arquitetura Multi-Tenant & RBAC**: Isolamento rigoroso por clínica (`company_id` + `TenantGuardService`) com controle de acesso por perfis (`superadmin`, `clinic_admin`, `physiotherapist` e `secretary`) e cotas por plano.
- **🔐 Segurança & LGPD**: Autenticação via Bearer Access Tokens (`@adonisjs/auth`) com revogação na troca de senha, `CORS_ORIGIN` configurável, rate limiting por endpoint (`@adonisjs/limiter`), validação HMAC com janela anti-replay no Mercado Pago, proteção anti-SSRF no Web Push, bloqueio pós-assinatura (`409 Conflict`), expiração de links públicos (`410 Gone` via `PUBLIC_SIGNATURE_TTL_DAYS`), logs de auditoria (`AuditService`) e minimização de dados sensíveis.
- **🔔 Central de Notificações, Novidades da Versão & Web Push**:
  - Notificações multi-tenant filtradas por perfil (`clinical`, `schedule`, `financial`, `birthday`, `system`) com paginação em `camelCase` e contador leve (`/notifications/unread-count`).
  - Catálogo de novidades da versão em código (`app/data/releases.ts`) com elegibilidade por data de cadastro, janela de expiração e confirmação única.
  - **Web Push na tela de bloqueio** (`web-push` com chaves VAPID e `urgency: 'high'`) para eventos em tempo real e **agendador automático em segundo plano** (`PushSchedulerService`) com lembretes 30 min antes de cada atendimento e resumo matinal diário.
- **👥 Pacientes & Agenda**: CRUD completo de pacientes, aniversariantes, agendamentos, evoluções clínicas e respostas enxutas otimizadas (sem blobs pesados em listagens).
- **📝 Avaliações & Fichas Personalizadas**: Módulos dinâmicos, campos customizáveis, modelos de fichas técnicas, suporte a escalas clínicas (como **MoCA**, **TC6**, **TSL 1min**, **NIHSS**, **PREP2**, **MRC**, **FPM**) e **assinatura digital pública** via token com validade configurável.
- **🤖 Relatórios Clínicos com IA**: Geração automática de análises clínicas e relatórios de evolução utilizando a API do **Google Gemini**, com histórico de laudos salvos.
- **⭐ Pesquisas de Satisfação (NPS)**: Envio e coleta de avaliações públicas de satisfação vinculadas ao paciente, com alerta imediato ao fisioterapeuta e gestor.
- **💰 Financeiro, Paginação, Estorno & Folha da Equipe**: Controle paginado de receitas/despesas, baixa e **estorno auditado de baixa** (`baixado` → `pendente`), além de prévia e geração de folha de pagamento e comissionamento.
- **💳 Assinaturas SaaS (Mercado Pago)**: Gestão de faturas mensais em lote, pagamento via **PIX** e **Checkout**, além de webhook dedicado para confirmação automática e notificação instantânea.

---

## 🛠️ Stack Tecnológica

| Camada | Tecnologias |
| :--- | :--- |
| **Runtime & Linguagem** | Node.js `>= 24`, TypeScript |
| **Framework** | AdonisJS 7 (`@adonisjs/core`, `@adonisjs/auth`, `@adonisjs/cors`, `@adonisjs/shield`, `@adonisjs/limiter`) |
| **ORM & Banco de Dados** | Lucid ORM, `better-sqlite3` (desenvolvimento local), `pg` / PostgreSQL (produção) |
| **Validação** | VineJS |
| **Integrações** | Mercado Pago SDK, Google Gemini API, `web-push` (VAPID), Baileys / QRCode |
| **Qualidade & Testes** | Japa (12 testes funcionais), ESLint, Prettier, `tsc --noEmit` |

---

## 📂 Estrutura do Projeto

```text
api-fisio/
├── app/
│   ├── controllers/     # Controladores HTTP (auth, pacientes, agenda, notificações, IA, financeiro, SaaS, webhooks)
│   ├── data/            # Catálogo versionado de novidades (releases.ts)
│   ├── middleware/      # Autenticação e proteção de rotas
│   ├── models/          # Modelos Lucid (User, Company, Patient, Appointment, Notification, PushSubscription, etc.)
│   ├── services/        # Serviços (TenantGuard, Notification, WebPush, PushScheduler, Audit, MercadoPago, WhatsApp)
│   └── validators/      # Validações VineJS (incluindo push_subscription.ts)
├── config/              # Configurações de banco, CORS, auth, sessão, criptografia e rate limiter
├── database/
│   ├── migrations/      # Migrations SQL compatíveis com SQLite e PostgreSQL
│   └── seeders/         # Seeder inicial de empresa e usuários
├── start/
│   ├── env.ts           # Validação de variáveis de ambiente
│   ├── kernel.ts        # Registro de middlewares
│   ├── limiter.ts       # Regras de rate limit
│   ├── push_scheduler.ts# Agendador em segundo plano de lembretes Push (ambiente web)
│   └── routes.ts        # Definição de todas as rotas (/api/v1)
├── tests/functional/    # Suíte Japa (segurança multi-tenant/RBAC, financeiro, notificações/push, assinatura pública)
├── BACKEND_STANDARDS.md # Guia oficial de regras e padrões do backend
├── Procfile             # Comando de inicialização para deploy (Railway)
└── .env.example         # Modelo de variáveis de ambiente
```

---

## 🚀 Como Executar Localmente

### Pré-requisitos

- **Node.js `>= 24.0.0`** e **npm**
- SQLite já vem pronto via `better-sqlite3` (nenhum banco externo é necessário em desenvolvimento; PostgreSQL é opcional).

### Passo a passo

1. **Clone o repositório e acesse a pasta:**
   ```bash
   git clone https://github.com/MateusKrPitta/api-fisio.git
   cd api-fisio
   ```

2. **Instale as dependências:**
   ```bash
   npm install
   ```

3. **Configure o arquivo `.env`:**
   ```bash
   cp .env.example .env
   node ace generate:key
   ```
   > Para desenvolvimento local com SQLite, recomenda-se definir `DB_CONNECTION=sqlite` e `LIMITER_STORE=memory` no `.env`.

4. **Gere os arquivos internos, execute as migrations e o seeder:**
   ```bash
   node ace build
   node ace migration:run
   node ace db:seed
   ```

5. **Inicie o servidor em modo desenvolvimento (HMR):**
   ```bash
   npm run dev
   ```

A API estará disponível em **`http://localhost:3333`** (prefixo principal: **`/api/v1`**).

### 👤 Usuários iniciais (Seeder)

| Perfil | E-mail | Senha |
| :--- | :--- | :--- |
| **Superadmin** | `admin@sistema.com.br` | `admin` |
| **Admin da Clínica** | `milene@crefito.com.br` | `admin` |

> ⚠️ Altere as senhas padrão antes de usar em produção.

---

## ⚙️ Variáveis de Ambiente

| Variável | Obrigatória | Descrição |
| :--- | :---: | :--- |
| `PORT` | Não | Porta HTTP do servidor (padrão: `3333`) |
| `HOST` | Não | Host de escuta (padrão: `localhost`) |
| `NODE_ENV` | Não | `development`, `production` ou `test` |
| `APP_KEY` | Sim | Chave de criptografia gerada por `node ace generate:key` |
| `APP_URL` | Não | URL pública da aplicação (usada para callbacks/webhooks) |
| `DB_CONNECTION` | Não | `sqlite` (padrão em dev) ou `pg` (padrão em produção) |
| `DATABASE_URL` | Prod | String de conexão PostgreSQL (suporta também `DB_HOST`, `PGHOST`, etc.) |
| `CORS_ORIGIN` | Prod | Origens permitidas separadas por vírgula (ex.: `https://seu-frontend.vercel.app`) |
| `LIMITER_STORE` | Não | `memory` (ideal para SQLite local) ou `database` |
| `PUBLIC_SIGNATURE_TTL_DAYS` | Não | Validade em dias dos links públicos de assinatura (padrão: `7`) |
| `VAPID_PUBLIC_KEY` | Push | Chave pública VAPID para Web Push (`npx web-push generate-vapid-keys`) |
| `VAPID_PRIVATE_KEY` | Push | Chave privada VAPID para Web Push (nunca expor no frontend) |
| `VAPID_SUBJECT` | Push | Contato do remetente VAPID (ex.: `mailto:suporte@fismovie.com.br`) |
| `GEMINI_API_KEY` | Opcional | Chave da API do Google Gemini para relatórios clínicos com IA |
| `MP_ACCESS_TOKEN` | Opcional | Access Token do Mercado Pago (também configurável via painel Superadmin) |
| `MP_PUBLIC_KEY` | Opcional | Public Key do Mercado Pago |
| `MP_WEBHOOK_SECRET` | Prod | Segredo HMAC para validação e proteção anti-replay dos webhooks do Mercado Pago |
| `SEED_SECRET_KEY` | Opcional | Chave enviada via header `x-seed-key` para autorizar `/api/v1/system-init-seed` |

---

## 📡 Principais Rotas da API

Todas as rotas da aplicação utilizam o prefixo `/api/v1`:

| Módulo | Endpoints Principais |
| :--- | :--- |
| **Autenticação** | `POST /auth/signup`, `POST /auth/login`, `GET /account/profile`, `POST /account/logout` |
| **Dashboard** | `GET /dashboard` |
| **Notificações & Web Push** | `GET /notifications/unread-count`, `GET /notifications`, `PATCH /notifications/:id/read`, `PATCH /notifications/read-all`, `GET /notifications/releases/:version`, `POST /notifications/releases/:version/seen`, `GET /notifications/push/vapid-key`, `POST /notifications/push/subscribe`, `POST /notifications/push/unsubscribe`, `POST /notifications/push/test` |
| **Pacientes & Aniversariantes** | `GET/POST/PUT/DELETE /patients`, `GET /patients/:id/evolutions`, `GET /birthdays` |
| **Agendamentos** | `GET/POST/PUT/DELETE /appointments`, `POST /appointments/:id/baixa` |
| **Avaliações & Fichas** | `GET/POST/PUT/DELETE /custom-modules`, `/form-templates`, `/patients/:patientId/form-records` |
| **Assinatura & NPS Públicos** | `GET/POST /public/evaluations/:token(/sign)`, `GET/POST /public/satisfaction-surveys/:token` |
| **Relatórios com IA** | `POST /patients/:patientId/ai-report`, `POST /patients/:patientId/evolution-ai-report`, `GET/POST /patients/:patientId/saved-reports` |
| **Financeiro & Folha** | `GET/POST/PUT/DELETE /financial-records` (paginado + estorno), `GET /financial-records/payroll/preview`, `POST /financial-records/payroll/generate` |
| **Empresas & Equipe** | `GET/POST/PUT/DELETE /companies`, `GET/POST/PUT/DELETE /team`, `GET /team/quota` |
| **Assinaturas & Mercado Pago** | `GET/POST/PUT/DELETE /subscription-invoices`, `POST .../pix`, `POST .../checkout`, `POST /webhooks/mercadopago` |
| **Configurações (Superadmin)** | `GET/POST /system-settings`, `POST /system-settings/test-mercadopago` |

---

## 🧪 Testes & Padrões de Engenharia

- **Suíte funcional Japa (`node ace test`)**: cobre isolamento multi-tenant e RBAC, paginação/estorno financeiro, integridade/expiração de assinatura pública, elegibilidade de novidades, anti-SSRF em Web Push e lembretes do `PushSchedulerService`.
- **Guia de Padrões**: consulte [BACKEND_STANDARDS.md](./BACKEND_STANDARDS.md) antes de criar ou alterar rotas, controllers, validators, services ou migrations.

---

## 📜 Scripts Disponíveis

```bash
npm run dev        # Inicia o servidor de desenvolvimento com HMR
npm run build      # Compila o projeto TypeScript para build/
npm run start      # Executa migrations, seed e inicia o servidor de produção
npm run typecheck  # Verifica tipos com TypeScript (tsc --noEmit)
npm run lint       # Executa ESLint
npm run format     # Formata o código com Prettier
npm run test       # Executa a suíte de testes (Japa)
```

---

## ☁️ Deploy

O projeto possui [Procfile](./Procfile) configurado para deploy em plataformas como **Railway**, executando automaticamente as migrations, o seeder e o servidor compilado:

```bash
node build/ace.js migration:run --force; node build/ace.js db:seed; node build/bin/server.js
```

---

## 📄 Licença

Distribuído sob a licença **MIT**.
