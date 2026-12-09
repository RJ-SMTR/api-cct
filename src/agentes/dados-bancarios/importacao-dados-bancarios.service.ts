import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RoleEnum } from 'src/roles/roles.enum';
import {
  cpfDaLinha,
  DadosBancarios,
  lerLinhasDaPlanilha,
  LinhaPlanilha,
  normalizarDadosBancarios,
} from './importacao-dados-bancarios.utils';

export type CategoriaImportacao =
  | 'inserido'
  | 'ja_tem_conta'
  | 'sem_guardador'
  | 'dados_invalidos'
  | 'cpf_repetido'
  | 'cpf_duplicado_no_sistema';

export interface LinhaImportacao {
  linha: number;
  cpf: string;
  nome: string;
  categoria: CategoriaImportacao;
  motivo: string | null;
  userId: number | null;
  dados: string | null;
}

export interface ResultadoImportacao {
  /** false = simulação: nada foi gravado. */
  aplicado: boolean;
  total: number;
  resumo: Record<CategoriaImportacao, number>;
  linhas: LinhaImportacao[];
}

interface Guardador {
  id: number;
  cpf: string;
  fullName: string | null;
  bankCode: number | null;
  bankAgency: string | null;
  bankAccount: string | null;
  bankAccountDigit: string | null;
}

const TAMANHO_CPF = 11;
const vazio = (valor: unknown) => valor === null || valor === undefined || String(valor).trim() === '';
const descrever = (d: DadosBancarios) => `${d.bankCode} ag ${d.bankAgency} cc ${d.bankAccount}-${d.bankAccountDigit}`;

/**
 * Importa os dados bancários dos guardadores a partir da planilha do sindicato, casando pelo CPF.
 * Só preenche guardador SEM conta: quem já tem qualquer dado bancário nunca é alterado.
 */
@Injectable()
export class ImportacaoDadosBancariosService {
  private readonly logger = new Logger(ImportacaoDadosBancariosService.name);

  constructor(private readonly dataSource: DataSource) {}

  async importar(arquivo: Buffer, aplicar: boolean): Promise<ResultadoImportacao> {
    const linhas = lerLinhasDaPlanilha(arquivo);
    const guardadoresPorCpf = await this.buscarGuardadores([...new Set(linhas.map(cpfDaLinha).filter((cpf) => cpf.length === TAMANHO_CPF))]);

    const resultado: LinhaImportacao[] = [];
    const registrar = (l: LinhaPlanilha, categoria: CategoriaImportacao, motivo: string | null, extra: Partial<LinhaImportacao> = {}) =>
      resultado.push({ linha: l.linha, cpf: cpfDaLinha(l), nome: l.nome, categoria, motivo, userId: null, dados: null, ...extra });

    const porCpf = new Map<string, LinhaPlanilha[]>();
    linhas.forEach((l) => porCpf.set(cpfDaLinha(l), [...(porCpf.get(cpfDaLinha(l)) ?? []), l]));

    const gravar: { linha: LinhaPlanilha; userId: number; dados: DadosBancarios }[] = [];
    for (const [cpf, ocorrencias] of porCpf) {
      if (cpf.length !== TAMANHO_CPF) {
        // Completar com zeros só vale até 11 dígitos; acima disso o número não é um CPF.
        ocorrencias.forEach((l) => registrar(l, 'dados_invalidos', `CPF com mais de ${TAMANHO_CPF} dígitos (${l.cpf})`));
        continue;
      }
      const normalizadas = ocorrencias.map((l) => ({ l, n: normalizarDadosBancarios(l) }));
      const assinaturas = new Set(normalizadas.flatMap((o) => (o.n.ok ? [JSON.stringify(o.n.dados)] : [])));
      if (ocorrencias.length > 1 && assinaturas.size > 1) {
        normalizadas.forEach((o) => registrar(o.l, 'cpf_repetido', 'CPF repetido na planilha com dados bancários diferentes'));
        continue;
      }
      const principal = normalizadas.find((o) => o.n.ok) ?? normalizadas[0];
      normalizadas
        .filter((o) => o !== principal)
        .forEach((o) => registrar(o.l, 'cpf_repetido', 'CPF repetido na planilha (mesmos dados já considerados)'));

      const guardadores = guardadoresPorCpf.get(cpf) ?? [];
      if (guardadores.length === 0) {
        registrar(principal.l, 'sem_guardador', 'CPF não encontrado entre os guardadores');
        continue;
      }
      if (guardadores.length > 1) {
        registrar(principal.l, 'cpf_duplicado_no_sistema', `CPF com ${guardadores.length} guardadores (ids ${guardadores.map((g) => g.id).join(', ')})`);
        continue;
      }
      const guardador = guardadores[0];
      const jaTemConta = [guardador.bankCode, guardador.bankAgency, guardador.bankAccount, guardador.bankAccountDigit].some((v) => !vazio(v));
      if (jaTemConta) {
        registrar(principal.l, 'ja_tem_conta', 'Guardador já tem dados bancários (não alterado)', { userId: guardador.id });
        continue;
      }
      if (!principal.n.ok) {
        registrar(principal.l, 'dados_invalidos', principal.n.motivo, { userId: guardador.id });
        continue;
      }
      gravar.push({ linha: principal.l, userId: guardador.id, dados: principal.n.dados });
      registrar(principal.l, 'inserido', principal.n.ajuste ?? null, { userId: guardador.id, dados: descrever(principal.n.dados) });
    }

    if (aplicar && gravar.length) {
      const naoGravados = await this.gravar(gravar);
      naoGravados.forEach((userId) => {
        const linha = resultado.find((r) => r.userId === userId && r.categoria === 'inserido');
        if (linha) Object.assign(linha, { categoria: 'ja_tem_conta', motivo: 'Guardador recebeu dados bancários enquanto a importação rodava (não alterado)', dados: null });
      });
      this.logger.log(`Importação de dados bancários: ${gravar.length - naoGravados.length} guardadores atualizados de ${linhas.length} linhas.`);
    }

    resultado.sort((a, b) => a.linha - b.linha);
    const resumo = {
      inserido: 0,
      ja_tem_conta: 0,
      sem_guardador: 0,
      dados_invalidos: 0,
      cpf_repetido: 0,
      cpf_duplicado_no_sistema: 0,
    } as Record<CategoriaImportacao, number>;
    resultado.forEach((r) => (resumo[r.categoria] += 1));
    return { aplicado: aplicar, total: resultado.length, resumo, linhas: resultado };
  }

  private async buscarGuardadores(cpfs: string[]): Promise<Map<string, Guardador[]>> {
    if (cpfs.length === 0) return new Map();
    const registros: Guardador[] = await this.dataSource.query(
      `SELECT id, lpad(regexp_replace("cpfCnpj", '\\D', '', 'g'), 11, '0') AS cpf, "fullName",
              "bankCode", "bankAgency", "bankAccount", "bankAccountDigit"
         FROM public."user"
        WHERE "roleId" = $1 AND "deletedAt" IS NULL AND "cpfCnpj" IS NOT NULL
          AND length(regexp_replace("cpfCnpj", '\\D', '', 'g')) BETWEEN 1 AND 11
          AND lpad(regexp_replace("cpfCnpj", '\\D', '', 'g'), 11, '0') = ANY($2)`,
      [RoleEnum.agentes, cpfs],
    );
    const mapa = new Map<string, Guardador[]>();
    registros.forEach((g) => mapa.set(g.cpf, [...(mapa.get(g.cpf) ?? []), g]));
    return mapa;
  }

  /** Grava tudo numa transação. Devolve os ids que não foram gravados porque já tinham conta no momento do UPDATE. */
  private async gravar(itens: { userId: number; dados: DadosBancarios }[]): Promise<number[]> {
    return this.dataSource.transaction(async (manager) => {
      const naoGravados: number[] = [];
      for (const { userId, dados } of itens) {
        // A condição se repete no UPDATE: se alguém preencheu no meio tempo, não sobrescreve.
        const [, linhasAfetadas] = await manager.query(
          `UPDATE public."user"
              SET "bankCode" = $2, "bankAgency" = $3, "bankAccount" = $4, "bankAccountDigit" = $5,
                  "bankDataUpdatedAt" = now(), "updatedAt" = now()
            WHERE id = $1 AND "roleId" = $6
              AND "bankCode" IS NULL AND coalesce("bankAgency", '') = '' AND coalesce("bankAccount", '') = '' AND coalesce("bankAccountDigit", '') = ''`,
          [userId, dados.bankCode, dados.bankAgency, dados.bankAccount, dados.bankAccountDigit, RoleEnum.agentes],
        );
        if (!linhasAfetadas) naoGravados.push(userId);
      }
      return naoGravados;
    });
  }
}
