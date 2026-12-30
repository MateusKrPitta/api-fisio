# FisMovie — Guia Oficial de Regras & Padrões de Backend (`BACKEND_STANDARDS.md`)

> **Objetivo:** Estabelecer regras claras de arquitetura, segurança multi-tenant, validação, respostas HTTP, banco de dados, logs e tipagem para toda criação ou refatoração na `api-fisio` (AdonisJS v7 + TypeScript + Lucid ORM + VineJS).

---

## 1. Arquitetura & Organização de Camadas

Cada responsabilidade deve ficar em sua camada — controllers não devem acumular 500+ linhas de regra de negócio:

| Camada | Pasta | Responsabilidade |
| :--- | :--- | :--- |
| **Rotas** | `start/routes.ts` | Apenas mapeamento declarativo de rotas, middlewares e rate limiters. **Proibido** escrever lógica de banco/negócio inline em closures de rota. |
| **Validators** | `app/validators/` | Validação e sanitização de payload via **VineJS** (`vine.compile(...)`). |
| **Controllers** | `app/controllers/` | Orquestração HTTP enxuta: autenticar, validar payload, verificar RBAC/tenant, chamar Service/Model e retornar resposta padronizada. Meta: `< 300` linhas por controller. |
| **Services** | `app/services/` | Regras de negócio complexas, integrações externas (Mercado Pago, Gemini AI, WhatsApp), geração de agendas recorrentes, cálculo de folha de pagamento e auditoria. |
| **Models** | `app/models/` | Schema, relacionamentos Lucid, hooks de auditoria e serialização segura (`serializeAs: null` para segredos/senhas). |
| **Middleware** | `app/middleware/` | Autenticação, controle de acesso transversal, formato JSON. |

- **Sem arquivos órfãos:** Não manter controllers ou services sem rota/uso ativo (ou documentar explicitamente como experimental).

---

## 2. Segurança, Multi-Tenancy (`company_id`) & RBAC

O FisMovie é um **SaaS Multi-Tenant**. O isolamento de dados entre clínicas é a regra número 1 de segurança.

### Regras de Isolamento Multi-Tenant
1. **Nunca confiar apenas em `params.id`** — toda busca/edição/exclusão deve filtrar pelo escopo do tenant (`company_id` ou vínculo com usuário da mesma clínica).
2. **Perfis (RBAC) oficiais:**
   - `superadmin`: acesso global administrativo (gestão de clínicas, assinaturas SaaS e configurações do sistema).
   - `clinic_admin`: acesso total aos dados da **sua** clínica (`companyId`).
   - `physiotherapist`: acesso aos pacientes vinculados a ele (ou da clínica, conforme regra do módulo); **não pode** excluir registros restritos nem alterar dados financeiros/equipe de terceiros.
   - `secretary`: acesso a pacientes e agenda da **sua** clínica; **não pode** acessar dados administrativos restritos.
3. **Atenção ao filtro por `user_id` vs `company_id`:**
   - Recursos compartilhados na clínica (pacientes, avaliações, agendamentos, módulos/fichas, financeiro) **não devem** bloquear `clinic_admin` ou `secretary` por filtrar exclusivamente `.where('user_id', user.id)`.
   - Centralizar o filtro de escopo em helper/service compartilhado (ex.: `TenantScopeService` ou método reutilizável).
4. **Proibido segredo em query string:**
   - Chaves de API, tokens administrativos e segredos (como `SEED_SECRET_KEY`) devem trafegar **exclusivamente em headers HTTP** (`x-seed-key`, `Authorization`), nunca em `request.input('key')` na URL (evita vazamento em logs de proxy/Railway).
5. **Rate Limiting obrigatório:**
   - Todas as rotas públicas (`auth/login`, `auth/signup`, `public/evaluations/:token/sign`, `public/satisfaction-surveys/:token`, `webhooks/mercadopago`) e rotas de alto custo (`ai-report`, `evolution-ai-report`) devem usar limiters dedicados de `start/limiter.ts`.
6. **Dados sensíveis nunca serializados:**
   - Campos como `password`, tokens privados, chaves de webhook e segredos de API nunca devem sair em `toJSON()` ou respostas de endpoints.

---

## 3. Validação de Entrada (VineJS Obrigatório)

1. **Todo endpoint `POST` e `PUT`/`PATCH` deve validar o corpo com VineJS** (`await request.validateUsing(...)`), criando um arquivo dedicado em `app/validators/<recurso>.ts`.
2. **Proibido** usar `request.all()` diretamente para gravar no banco (previne mass assignment). Evitar `request.only()` sem validação de tipos/limites.
3. **Campos obrigatórios no backend devem espelhar o frontend:**
   - Paciente: `name` (`minLength(3)`), `cpf` (`^\d{3}\.\d{3}\.\d{3}-\d{2}$`), `phone` (`minLength(10)`), `birthdate`, `gender`.
   - Lançamentos financeiros e faturas: `title` não vazio, `amount > 0`, `date`/`dueDate` válida.
   - Membros da equipe: `fullName`, `email` válido, `password` obrigatória na criação, `role` dentro de enum permitido.
4. **Contrato único de nomenclatura (`camelCase`):**
   - Novos endpoints e validadores devem adotar `camelCase` no JSON (`sessionRate`, `maritalStatus`, `emergencyContact`, `templateId`), evitando duplicar `camelCase` + `snake_case` no mesmo schema (manter fallback legado apenas quando necessário para compatibilidade temporária).
5. **Validação de parâmetros de rota e paginação:**
   - Validar `params.id` / `params.patientId` como inteiro positivo (`> 0`).
   - Sempre limitar `limit` em paginação (`Math.min(Math.max(Number(limit) || 10, 1), 100)`) para impedir consultas sem teto.

---

## 4. Contrato Padrão de Respostas HTTP & Erros

### Códigos HTTP Oficiais
| Operação | Status | Retorno |
| :--- | :---: | :--- |
| Consulta bem-sucedida | `200 OK` | Objeto ou `{ meta, data }` (paginado) |
| Criação | `201 Created` | Recurso criado |
| Exclusão sem corpo / com mensagem | `204 No Content` ou `200 OK` | Vazio ou `{ message }` |
| Erro de negócio / parâmetro inválido | `400 Bad Request` | `{ error, message }` |
| Não autenticado | `401 Unauthorized` | `{ error, message }` |
| Sem permissão (RBAC / plano) | `403 Forbidden` | `{ error, message }` |
| Recurso não encontrado (ou fora do tenant) | `404 Not Found` | `{ error, message }` |
| Conflito (horário / duplicidade) | `409 Conflict` | `{ error, message }` |
| Erro de validação VineJS | `422 Unprocessable Entity` | `{ error, message, errors }` |
| Erro interno inesperado | `500 Internal Server Error` | `{ error, message }` *(sem stack trace em produção)* |

### Regra de Formato de Erro (Unificado)
- **Sempre retornar `{ error: string, message: string }`** (ou padronizar em `error` + `message` no `HttpExceptionHandler` e em todos os controllers) para que o frontend nunca precise adivinhar se a resposta veio em `error` ou `message`.
- Em erros `422`, manter `errors: [{ field, message, rule }]` do VineJS junto da primeira mensagem amigável em `error`/`message`.

---

## 5. Banco de Dados, Lucid ORM & Migrations (SQLite + PostgreSQL)

O projeto roda em **SQLite** no desenvolvimento local (`better-sqlite3`) e **PostgreSQL** em produção (`pg` / Railway). **Toda query e migration deve funcionar em ambos!**

### Regras de Compatibilidade SQLite + PostgreSQL
1. **Busca case-insensitive:** Sempre usar `query.whereILike('col', '%termo%')` do Lucid — **proibido** `query.where('col', 'ilike', ...)` (quebra no SQLite).
2. **Migrations:**
   - **Proibido** `this.schema.createTableIfNotExists(...)` (gera avisos no Knex e falha silenciosamente em `alterTable` subsequentes). Usar sempre:
     ```ts
     const hasTable = await this.schema.hasTable(this.tableName)
     if (!hasTable) {
       this.schema.createTable(this.tableName, (table) => { ... })
     }
     ```
   - Sempre criar índices (`table.index(...)`) para colunas frequentemente filtradas: `company_id`, `user_id`, `patient_id`, `date`, `status`, `token`.
   - Sempre definir chaves estrangeiras com política explícita (`onDelete('CASCADE')` ou `onDelete('SET NULL')`).
   - Toda migration deve ter `down()` funcional.
3. **Transações (`db.transaction`):**
   - Operações que gravam múltiplos registros relacionados (ex.: criar paciente + gerar plano recorrente na agenda; criar empresa + usuário admin + equipe inicial; atualizar módulo + recriar campos; gerar folha de pagamento) **devem** rodar dentro de `await db.transaction(async (trx) => { ... })` para evitar dados órfãos em caso de erro no meio.
4. **Tipos numéricos no Lucid:**
   - Respeitar os tipos gerados em `database/schema.ts` (ex.: `number | null` para `baseSalary`, `sessionRate`, `commissionPercentage` — nunca converter número para `String(...)` ao atribuir em campo numérico).

---

## 6. Logs, Auditoria & Tipagem TypeScript

1. **Logs estruturados com Pino (`logger`):**
   - **Proibido** `console.log`, `console.warn` ou `console.error` em `app/`.
   - Usar sempre `import logger from '@adonisjs/core/services/logger'` (`logger.info`, `logger.warn`, `logger.error({ err }, 'mensagem')`).
2. **Auditoria LGPD (`AuditService`):**
   - Ações críticas sobre dados clínicos sensíveis (criação, edição, exclusão de pacientes e prontuários, assinatura digital, alterações financeiras/assinaturas) devem registrar evento via `AuditService`.
3. **Tipagem estrita (Zero erros de `tsc`):**
   - `npm run typecheck` (`tsc --noEmit`) **deve passar com exit code 0** antes de qualquer commit/deploy.
   - **Evitar `any`** (`: any` / `as any`): tipar payloads com `Infer<typeof validator>`, modelos Lucid e DTOs explícitos.
4. **Tratamento de exceções:**
   - Nunca usar `catch (e) {}` vazio silencioso em operações críticas — sempre registrar via `logger.warn`/`logger.error` ou propagar para `HttpExceptionHandler`.

---

## 7. Notificações In-App, Novidades da Versão & Web Push (VAPID)

1. **Isolamento & RBAC obrigatórios (`NotificationService`):**
   - Toda notificação pertence a um `user_id` (e `company_id` quando aplicável) e respeita estritamente as categorias permitidas por perfil (`superadmin`: `financial`/`system`; `clinic_admin`: todas; `physiotherapist`: `clinical`/`schedule`/`birthday`/`system`; `secretary`: `schedule`/`birthday`/`system`).
   - Novos gatilhos devem usar `NotificationService` (nunca inserir direto na tabela em controllers) e ser **fail-safe** (falha de notificação nunca pode derrubar a transação principal).
2. **Performance & Enxugamento de Payload:**
   - Endpoints de listagem devem sempre usar `.select(...)` explícito (nunca carregar blobs base64 ou HTML completo em listagens) e paginação padronizada em `camelCase` (`{ total, perPage, currentPage, lastPage, firstPage, hasMorePages }`).
   - O badge do sininho consome exclusivamente `GET /notifications/unread-count` (payload mínimo + cache diário em memória para alertas operacionais).
3. **Novidades da Versão (`app/data/releases.ts`):**
   - Catálogo versionado em código. Deve sempre exigir: `user.createdAt < release.publishedAt` (não exibir comunicados antigos para usuários novos), janela `publishedAt <= now <= expiresAt`, filtro por `targetRoles` e controle persistido em `users.last_seen_release_version` + `dedupe_key`.
4. **Web Push (VAPID) — `WebPushService` & `push_subscriptions`:**
   - Configurar `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` no ambiente (gerar via `npx web-push generate-vapid-keys`).
   - Disparo sempre **assíncrono / não-bloqueante** (`void WebPushService.sendToUsers(...)`), reservado a eventos em tempo real (alertas diários usam `sendPush: false` para evitar spam).
   - Validar endpoints com VineJS (`app/validators/push_subscription.ts`), exigir `https://`, nunca serializar `p256dh`/`auth` (`serializeAs: null`), reatribuir `endpoint` no `updateOrCreate` ao trocar de conta no mesmo dispositivo e remover automaticamente inscrições expiradas (`404`/`410`).

---

## 8. Checklist Obrigatório (Novo Endpoint / Alteração)

- [ ] Rota registrada em `start/routes.ts` com `middleware.auth()` (ou limiter explícito se pública).
- [ ] Payload validado com **VineJS** em `app/validators/`.
- [ ] Isolamento multi-tenant (`company_id`) e verificação de `role` (RBAC) garantidos.
- [ ] Queries compatíveis com **SQLite e PostgreSQL** (`whereILike`, sem SQL específico de um banco).
- [ ] Operações compostas protegidas com `db.transaction`.
- [ ] Respostas de erro no formato padronizado (`{ error, message }`) e status HTTP correto.
- [ ] Logs usando `logger` (zero `console.*`).
- [ ] `npm run typecheck` passando com **0 erros**.
