# Descontos por consórcio - Estado

## Decisions

| ID | Decisão | Motivo | Data |
| --- | --- | --- | --- |
| AD-001 | Os artefatos do tlc ficam em `docs/specs/descontos-consorcios/`, e não em `.specs/`. No gate final, o `validate_state.py` roda com `--root` numa cópia temporária com `.specs/features/descontos-consorcios`. | Convenção do repositório (`docs/specs/consorcio-metrorio`). Sem `.specs/features`, o script diz "nothing to check" e passa sem conferir nada. | 2026-12-17 |
| AD-002 | Tarefas do front (T22 a T26) fazem commit no `app-cct`; a marcação delas no `tasks.md` (que mora na API) vai num commit logo em seguida no `api-cct`. | Um commit não pode atravessar dois repositórios; a marcação fica no mesmo passo da tarefa. | 2026-12-17 |

## Handoff

- Fase: Design aprovado em 2026-12-17. Tasks escritas (28 tarefas, T0 a T27, 7 fases), aguardando aprovação. Próximo: Execute.
- Branches: `feat/descontos-consorcios-api-v2` (worktree `api-cct/.claude/worktrees/descontos-v2`) e `feat/descontos-consorcios-v2` (worktree `app-cct/.claude/worktrees/descontos-v2`), ambas a partir de `origin/main`, sem push.
