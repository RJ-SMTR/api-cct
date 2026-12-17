# Descontos por consórcio - Estado

## Decisions

| ID | Decisão | Motivo | Data |
| --- | --- | --- | --- |
| AD-001 | Os artefatos do tlc ficam em `docs/specs/descontos-consorcios/`, e não em `.specs/`. No gate final, o `validate_state.py` roda com `--root` numa cópia temporária com `.specs/features/descontos-consorcios`. | Convenção do repositório (`docs/specs/consorcio-metrorio`). Sem `.specs/features`, o script diz "nothing to check" e passa sem conferir nada. | 2026-12-17 |

## Handoff

- Fase: Design escrito (abordagem "plano de desconto", bloqueio por OPA), aguardando aprovação. Próximo: Tasks.
- Branches: `feat/descontos-consorcios-api-v2` (worktree `api-cct/.claude/worktrees/descontos-v2`) e `feat/descontos-consorcios-v2` (worktree `app-cct/.claude/worktrees/descontos-v2`), ambas a partir de `origin/main`, sem push.
