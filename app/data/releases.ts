export type ReleaseTargetRole = 'superadmin' | 'clinic_admin' | 'physiotherapist' | 'secretary'

export interface ReleaseHighlight {
  title: string
  description: string
  tag?: 'novo' | 'melhoria' | 'correcao'
  link?: string
  roles?: ReleaseTargetRole[]
}

export interface SystemRelease {
  /** Identificador único da versão (ex.: '1.4.0') */
  version: string
  /** Data/hora ISO de publicação — usuários criados APÓS esta data nunca verão esta novidade */
  publishedAt: string
  /** Data/hora ISO de expiração — após esta data o aviso deixa de ser exibido automaticamente */
  expiresAt: string
  /** Perfis que podem visualizar este comunicado */
  targetRoles: ReleaseTargetRole[]
  /** Título exibido na notificação e no cabeçalho do modal */
  title: string
  /** Resumo curto exibido no sininho e subtítulo do modal */
  summary: string
  /** Se true, abre o modal central 1 única vez no próximo acesso; se false, fica apenas no sininho */
  showModal?: boolean
  /** Lista enxuta de 2 a 5 melhorias desta versão (cada item pode filtrar por roles específicos) */
  highlights: ReleaseHighlight[]
}

/**
 * Catálogo oficial de melhorias do FisMovie (versionado em código, zero peso no banco).
 *
 * Como publicar uma nova melhoria:
 * 1. Adicione um novo item no TOPO do array com uma nova `version` (ex.: '1.5.0').
 * 2. Defina `publishedAt` (agora) e `expiresAt` (ex.: +21 dias).
 * 3. Defina `targetRoles` para respeitar as permissões de cada perfil.
 *
 * Regras automáticas de exibição:
 * - Nunca exibe para usuários cadastrados depois de `publishedAt`.
 * - Nunca exibe após `expiresAt`.
 * - Nunca repete depois que o usuário confirma/fecha (`users.last_seen_release_version` + `dedupe_key`).
 */
export const SYSTEM_RELEASES: SystemRelease[] = [
  {
    version: '1.4.0',
    publishedAt: '2026-12-30T13:00:00.000Z',
    expiresAt: '2027-01-20T23:59:59.000Z',
    targetRoles: ['superadmin', 'clinic_admin', 'physiotherapist', 'secretary'],
    title: 'Novidades no FisMovie v1.4.0',
    summary: 'Central de notificações por perfil, estorno de baixa e navegação mais rápida.',
    showModal: true,
    highlights: [
      {
        title: 'Central de notificações inteligente',
        description:
          'Acompanhe alertas do seu perfil diretamente pelo sininho no topo, com filtros e página completa paginada.',
        tag: 'novo',
        link: '/notifications',
      },
      {
        title: 'Estorno de baixa no Financeiro e na Agenda',
        description:
          'Baixou um lançamento por engano? Agora é possível estornar com confirmação e auditoria sem excluir o registro.',
        tag: 'novo',
        link: '/financial',
        roles: ['clinic_admin'],
      },
      {
        title: 'Paginação rápida e API otimizada',
        description:
          'Tabelas financeiras paginadas com seletor de itens por página e respostas mais leves em todo o sistema.',
        tag: 'melhoria',
        link: '/financial',
        roles: ['clinic_admin'],
      },
      {
        title: 'Agenda lateral mais ágil e limpa',
        description:
          'Detalhes e evoluções clínicas agora abrem em painel lateral sem perder o contexto da semana.',
        tag: 'melhoria',
        link: '/appointments',
        roles: ['clinic_admin', 'physiotherapist', 'secretary'],
      },
      {
        title: 'Painel SaaS mais leve e alertas de faturas',
        description:
          'Consultas administrativas otimizadas e alertas automáticos para faturas pagas ou em atraso.',
        tag: 'melhoria',
        link: '/admin',
        roles: ['superadmin'],
      },
    ],
  },
]
