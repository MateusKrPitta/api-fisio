---
description: Regras obrigatórias de arquitetura, segurança e código do backend FisMovie (api-fisio)
---

# Regras Obrigatórias — Backend (`api-fisio`)

Antes de **qualquer nova criação ou modificação** em `api-fisio`, consulte e siga integralmente o arquivo `BACKEND_STANDARDS.md` na raiz deste repositório.

## Checklist Obrigatório antes de finalizar alterações
- [ ] Consultar `BACKEND_STANDARDS.md` para camadas (rotas, validators, controllers, services, models), multi-tenancy (`company_id`), RBAC, respostas HTTP, banco de dados e logs.
- [ ] Validar payloads de escrita (`POST`/`PUT`/`PATCH`) com **VineJS** em `app/validators/` (proibido `request.all()`).
- [ ] Garantir isolamento multi-tenant (`company_id`) e verificação de permissão por perfil (`superadmin`, `clinic_admin`, `physiotherapist`, `secretary`).
- [ ] Manter compatibilidade com **SQLite e PostgreSQL** (usar `whereILike`, nunca `ilike` raw; usar `hasTable` + `createTable` em novas migrations; proteger escritas múltiplas com `db.transaction`).
- [ ] Retornar erros no formato padronizado `{ error, message }` e usar `logger` do AdonisJS (zero `console.log`/`console.error` em `app/`).
- [ ] Executar `npm run typecheck` (`tsc --noEmit`) com **0 erros**.
