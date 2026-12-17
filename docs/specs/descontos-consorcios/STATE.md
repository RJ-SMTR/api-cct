# Descontos por consórcio - Estado

## Decisions

| ID | Decisão | Motivo | Data |
| --- | --- | --- | --- |
| AD-001 | Os artefatos do tlc ficam em `docs/specs/descontos-consorcios/`, e não em `.specs/`. No gate final, o `validate_state.py` roda com `--root` numa cópia temporária com `.specs/features/descontos-consorcios`. | Convenção do repositório (`docs/specs/consorcio-metrorio`). Sem `.specs/features`, o script diz "nothing to check" e passa sem conferir nada. | 2026-12-17 |
| AD-002 | Tarefas do front (T22 a T26) fazem commit no `app-cct`; a marcação delas no `tasks.md` (que mora na API) vai num commit logo em seguida no `api-cct`. | Um commit não pode atravessar dois repositórios; a marcação fica no mesmo passo da tarefa. | 2026-12-17 |

## Handoff

- Fase: Specify, Design e Tasks aprovados em 2026-12-17. Execute não começou.
- Próximo passo: T0, o ambiente de teste local (banco `api_teste_descontos` e `.env` do worktree). Ferramentas aprovadas: skill `tdd` nas tarefas de código da API, `domain-modeling` no T27, nenhum MCP.
- Em aberto: o modo de execução. A proposta era subagentes em 4 lotes (F1+F2, F3, F4+F5, F6+F7); o usuário decidiu encerrar antes de escolher.
- Ambiente: `npm ci` com Node 18.16.0 feito nos dois worktrees. O banco `api_teste_descontos` ainda não existe.
- Branches: `feat/descontos-consorcios-api-v2` (worktree `api-cct/.claude/worktrees/descontos-v2`) e `feat/descontos-consorcios-v2` (worktree `app-cct/.claude/worktrees/descontos-v2`), ambas a partir de `origin/main`, sem push.
