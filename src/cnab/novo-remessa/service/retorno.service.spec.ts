import { RetornoService } from './retorno.service';
import { OrdemPagamentoAgrupadoService } from './ordem-pagamento-agrupado.service';
import { DetalheAService } from 'src/cnab/service/pagamento/detalhe-a.service';
import { SftpService } from 'src/sftp/sftp.service';
import { StatusRemessaEnum } from 'src/cnab/enums/novo-remessa/status-remessa.enum';
import { CustomLogger } from 'src/utils/custom-logger';
import { SftpBackupFolder } from 'src/sftp/enums/sftp-backup-folder.enum';

const parseMock = jest.fn();
jest.mock('src/cnab/utils/cnab/cnab-104-utils', () => ({
  parseCnab240Pagamento: (...args: any[]) => parseMock(...args),
}));

/** Silencia logs do CustomLogger nos testes. */
beforeAll(() => {
  (global as any).__localTzOffset = 0;
  for (const m of ['debug', 'log', 'warn', 'error'] as const) {
    jest.spyOn(CustomLogger.prototype, m).mockImplementation(() => undefined);
  }
});

/** Monta o objeto que o parser produziria para um registro do retorno. */
function makeRegistro(ocorrenciaDetalheA: string, cpf = '55032451720', valor = 4497.6, numeroDocumentoEmpresa = 1) {
  return {
    detalheA: {
      ocorrencias: { value: ocorrenciaDetalheA.padEnd(10, ' ') },
      numeroDocumentoEmpresa: { convertedValue: numeroDocumentoEmpresa },
      valorLancamento: { convertedValue: valor },
      dataVencimento: { convertedValue: new Date('2026-01-01') },
      codigoBancoDestino: { convertedValue: '104' },
      codigoAgenciaDestino: { convertedValue: '0001' },
      contaCorrenteDestino: { convertedValue: '123' },
    },
    detalheB: { numeroInscricao: { convertedValue: cpf } },
  } as any;
}
function makeLote(ocorrenciaHeaderLote: string, registros: any[] = []) {
  return { headerLote: { ocorrencias: { value: ocorrenciaHeaderLote.padEnd(10, ' ') } }, registros } as any;
}
/** historico "fake" como o getHistorico retornaria (linha de oph). */
function makeHistorico(id: number, statusRemessa: StatusRemessaEnum, opaId = 1) {
  return { id, statusRemessa, ordemPagamentoAgrupadoId: opaId } as any;
}

describe('RetornoService', () => {
  let service: RetornoService;
  let opaService: jest.Mocked<Pick<OrdemPagamentoAgrupadoService,
    'getHistorico' | 'saveStatusHistorico' | 'propagarPagamentoPaiParaFilhas'>>;
  let detalheAService: jest.Mocked<Pick<DetalheAService, 'getDetalheARetorno' | 'atualizarValorLancamento'>>;
  let sftpService: jest.Mocked<Pick<SftpService, 'moveToBackup' | 'getFirstRetornoPagamento'>>;
  let transferenciaRetorno: { tratarRegistro: jest.Mock };

  beforeEach(() => {
    opaService = {
      getHistorico: jest.fn(),
      // replica o efeito colateral real: muta historico.statusRemessa
      saveStatusHistorico: jest.fn(async (h: any, s: any) => { await Promise.resolve(); h.statusRemessa = s; }),
      propagarPagamentoPaiParaFilhas: jest.fn(async () => { await Promise.resolve(); return 0; }),
    } as any;
    detalheAService = { getDetalheARetorno: jest.fn(), atualizarValorLancamento: jest.fn(async () => { await Promise.resolve(); return undefined; }) } as any;
    sftpService = { moveToBackup: jest.fn(async () => { await Promise.resolve(); return undefined; }), getFirstRetornoPagamento: jest.fn() } as any;
    transferenciaRetorno = { tratarRegistro: jest.fn(async () => { await Promise.resolve(); return false; }) };
    service = new RetornoService(opaService as any, detalheAService as any, sftpService as any, transferenciaRetorno as any);
  });

  /** helper: chama o metodo privado atualizarStatusRemessaHistorico */
  const atualizar = (lote: any, registro: any, detalheA: any) =>
    (service as any).atualizarStatusRemessaHistorico(lote, registro, detalheA);

  describe('valor cheio do Intersul ao efetivar', () => {
    const CNPJ_INTERSUL = '12464869000176';

    // Regressao (13/11/2026, detalhe_a 404802): o lote leva 95% da OPA (2.016.620,00, truncado) e o banco debita os
    // outros 5% como DEBITO AUTORIZADO. O valorLancamento efetivado tem de ser o valor cheio (= valorRealEfetivado =
    // valorTotal da OPA), nao lote x 1,05 = 2.117.451,00 (99,75%).
    it('Efetivado no Intersul => valorLancamento passa ao valor cheio (valorRealEfetivado), nao lote x 1,05', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);
      const detalheA = { id: 404802, valorLancamento: '2016620.00', valorRealEfetivado: '2122757.90' };
      await atualizar(makeLote('00'), makeRegistro('00', CNPJ_INTERSUL), detalheA);
      expect(detalheAService.atualizarValorLancamento).toHaveBeenCalledWith(404802, 2122757.9);
    });

    it('Aguardando + "00" no Intersul => Efetivado e valorLancamento = valorRealEfetivado', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);
      const detalheA = { id: 7, valorLancamento: 950, valorRealEfetivado: 1000 };
      await atualizar(makeLote('00'), makeRegistro('00', CNPJ_INTERSUL), detalheA);
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.objectContaining({ id: 10 }), StatusRemessaEnum.Efetivado);
      expect(detalheAService.atualizarValorLancamento).toHaveBeenCalledWith(7, 1000);
    });

    it('sem valorRealEfetivado, recompoe o valor cheio como lote / 0,95 (2 casas)', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);
      await atualizar(makeLote('00'), makeRegistro('00', CNPJ_INTERSUL), { id: 7, valorLancamento: '123.45' });
      expect(detalheAService.atualizarValorLancamento).toHaveBeenCalledWith(7, 129.95);
    });

    it('NaoEfetivado reaberto com "00" no Intersul tambem passa ao valor cheio', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.NaoEfetivado)]);
      await atualizar(makeLote('00'), makeRegistro('00', CNPJ_INTERSUL), { id: 7, valorLancamento: 190, valorRealEfetivado: 200 });
      expect(detalheAService.atualizarValorLancamento).toHaveBeenCalledWith(7, 200);
    });

    it('outro favorecido nao recebe acrescimo', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);
      await atualizar(makeLote('00'), makeRegistro('00', '12464539000180'), { id: 7, valorLancamento: 1000 });
      expect(detalheAService.atualizarValorLancamento).not.toHaveBeenCalled();
    });

    it('BD (Aguardando) e PendenciaPaga (pai/filha) nao recebem acrescimo', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.PreparadoParaEnvio)]);
      await atualizar(makeLote('00'), makeRegistro('BD', CNPJ_INTERSUL), { id: 7, valorLancamento: 1000 });
      opaService.getHistorico.mockResolvedValue([makeHistorico(11, StatusRemessaEnum.AguardandoPagamento), makeHistorico(12, StatusRemessaEnum.AguardandoPagamento)]);
      await atualizar(makeLote('00'), makeRegistro('00', CNPJ_INTERSUL), { id: 7, valorLancamento: 1000 });
      expect(detalheAService.atualizarValorLancamento).not.toHaveBeenCalled();
    });

    it('historico ja Efetivado (retorno repetido) nao soma de novo', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.Efetivado)]);
      await atualizar(makeLote('00'), makeRegistro('00', CNPJ_INTERSUL), { id: 7, valorLancamento: 1050 });
      expect(detalheAService.atualizarValorLancamento).not.toHaveBeenCalled();
    });
  });

  describe('atualizarStatusRemessaHistorico - maquina de estados', () => {
    it('PreparadoParaEnvio + header lote OK + detalheA "00" => AguardandoPagamento', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.PreparadoParaEnvio)]);
      await atualizar(makeLote('00'), makeRegistro('00'), { id: 1 });
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(
        expect.objectContaining({ id: 10 }), StatusRemessaEnum.AguardandoPagamento);
    });

    it('PreparadoParaEnvio + detalheA "BD" => AguardandoPagamento', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.PreparadoParaEnvio)]);
      await atualizar(makeLote('00'), makeRegistro('BD'), { id: 1 });
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.anything(), StatusRemessaEnum.AguardandoPagamento);
    });

    it('PreparadoParaEnvio + detalheA com erro ("AI") => NaoEfetivado', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.PreparadoParaEnvio)]);
      await atualizar(makeLote('00'), makeRegistro('AI'), { id: 1 });
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.anything(), StatusRemessaEnum.NaoEfetivado);
    });

    it('PreparadoParaEnvio + header lote com erro => NaoEfetivado e ABORTA os demais historicos', async () => {
      opaService.getHistorico.mockResolvedValue([
        makeHistorico(10, StatusRemessaEnum.PreparadoParaEnvio),
        makeHistorico(11, StatusRemessaEnum.PreparadoParaEnvio),
      ]);
      await atualizar(makeLote('AG'), makeRegistro('00'), { id: 1 });
      expect(opaService.saveStatusHistorico).toHaveBeenCalledTimes(1);
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(
        expect.objectContaining({ id: 10 }), StatusRemessaEnum.NaoEfetivado);
      // nao propaga quando o header lote falhou (return antes)
      expect(opaService.propagarPagamentoPaiParaFilhas).not.toHaveBeenCalled();
    });

    it('AguardandoPagamento + "00", indice 0 => Efetivado', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);
      await atualizar(makeLote('00'), makeRegistro('00'), { id: 1 });
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.anything(), StatusRemessaEnum.Efetivado);
    });

    it('AguardandoPagamento + "00", mais de um historico (pai+filhas) => todos viram PendenciaPaga', async () => {
      opaService.getHistorico.mockResolvedValue([
        makeHistorico(10, StatusRemessaEnum.AguardandoPagamento),
        makeHistorico(11, StatusRemessaEnum.AguardandoPagamento),
        makeHistorico(12, StatusRemessaEnum.AguardandoPagamento),
      ]);
      await atualizar(makeLote('00'), makeRegistro('00'), { id: 1 });
      expect(opaService.saveStatusHistorico).toHaveBeenNthCalledWith(1,
        expect.objectContaining({ id: 10 }), StatusRemessaEnum.PendenciaPaga);
      expect(opaService.saveStatusHistorico).toHaveBeenNthCalledWith(2,
        expect.objectContaining({ id: 11 }), StatusRemessaEnum.PendenciaPaga);
      expect(opaService.saveStatusHistorico).toHaveBeenNthCalledWith(3,
        expect.objectContaining({ id: 12 }), StatusRemessaEnum.PendenciaPaga);
    });

    it('AguardandoPagamento + header lote com erro => NaoEfetivado', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);
      await atualizar(makeLote('AG'), makeRegistro('00'), { id: 1 });
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.anything(), StatusRemessaEnum.NaoEfetivado);
    });

    it('AguardandoPagamento + detalheA com erro ("02") => NaoEfetivado', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);
      await atualizar(makeLote('00'), makeRegistro('02'), { id: 1 });
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.anything(), StatusRemessaEnum.NaoEfetivado);
    });

    it('historico ja finalizado (Efetivado/NaoEfetivado/PendenciaPaga) => nao altera', async () => {
      opaService.getHistorico.mockResolvedValue([
        makeHistorico(10, StatusRemessaEnum.Efetivado),
        { ...makeHistorico(11, StatusRemessaEnum.NaoEfetivado), motivoStatusRemessa: '02' },
        makeHistorico(12, StatusRemessaEnum.PendenciaPaga),
      ]);
      await atualizar(makeLote('00'), makeRegistro('00'), { id: 1 });
      expect(opaService.saveStatusHistorico).not.toHaveBeenCalled();
    });

    describe('reenvio apos rejeicao do arquivo inteiro (NaoEfetivado sem motivo)', () => {
      const rejeitado = (motivo?: string) => ({ ...makeHistorico(20, StatusRemessaEnum.NaoEfetivado), motivoStatusRemessa: motivo });

      it('"BD" do reenvio => AguardandoPagamento', async () => {
        opaService.getHistorico.mockResolvedValue([rejeitado('')]);
        await atualizar(makeLote('00'), makeRegistro('BD'), { id: 1 });
        expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.anything(), StatusRemessaEnum.AguardandoPagamento);
      });

      it('"00" do reenvio => Efetivado', async () => {
        opaService.getHistorico.mockResolvedValue([rejeitado(undefined)]);
        await atualizar(makeLote('00'), makeRegistro('00'), { id: 1 });
        expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.anything(), StatusRemessaEnum.Efetivado);
      });

      it('"00" com pai/filhas => PendenciaPaga', async () => {
        opaService.getHistorico.mockResolvedValue([rejeitado(''), makeHistorico(21, StatusRemessaEnum.AguardandoPagamento)]);
        await atualizar(makeLote('00'), makeRegistro('00'), { id: 1 });
        expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.objectContaining({ id: 20 }), StatusRemessaEnum.PendenciaPaga);
      });

      it('NaoEfetivado COM motivo (erro real do pagamento) nao reabre', async () => {
        opaService.getHistorico.mockResolvedValue([rejeitado('AI')]);
        await atualizar(makeLote('00'), makeRegistro('00'), { id: 1 });
        expect(opaService.saveStatusHistorico).not.toHaveBeenCalled();
      });

      it('retorno com erro (header em branco ou detalhe com erro) nao reabre', async () => {
        opaService.getHistorico.mockResolvedValue([rejeitado('')]);
        await atualizar(makeLote(''), makeRegistro('00'), { id: 1 });
        await atualizar(makeLote('00'), makeRegistro('AH'), { id: 1 });
        expect(opaService.saveStatusHistorico).not.toHaveBeenCalled();
      });
    });
  });

  describe('propagacao para ordens filhas', () => {
    it('chama propagarPagamentoPaiParaFilhas com o id do detalheA apos o loop', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);
      await atualizar(makeLote('00'), makeRegistro('00'), { id: 777 });
      expect(opaService.propagarPagamentoPaiParaFilhas).toHaveBeenCalledWith(777);
    });

    it('NAO propaga quando o header lote falhou (early return)', async () => {
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.PreparadoParaEnvio)]);
      await atualizar(makeLote('HF'), makeRegistro('00'), { id: 777 });
      expect(opaService.propagarPagamentoPaiParaFilhas).not.toHaveBeenCalled();
    });
  });

  describe('salvarRetorno', () => {
    const cnab = { name: 'retorno.ret', content: 'RAW' };

    it('registro com match => atualiza e move para o backup de sucesso', async () => {
      parseMock.mockReturnValue({ lotes: [makeLote('00', [makeRegistro('00')])] });
      detalheAService.getDetalheARetorno.mockResolvedValue([{ id: 1 } as any]);
      opaService.getHistorico.mockResolvedValue([makeHistorico(10, StatusRemessaEnum.AguardandoPagamento)]);

      await service.salvarRetorno(cnab);

      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(expect.anything(), StatusRemessaEnum.Efetivado);
      expect(sftpService.moveToBackup).toHaveBeenCalledWith('retorno.ret', SftpBackupFolder.RetornoSuccess, 'RAW');
    });

    it('registro sem match => nao altera nada, loga warn, ainda move para sucesso', async () => {
      parseMock.mockReturnValue({ lotes: [makeLote('00', [makeRegistro('00')])] });
      detalheAService.getDetalheARetorno.mockResolvedValue([]);

      await service.salvarRetorno(cnab);

      expect(opaService.saveStatusHistorico).not.toHaveBeenCalled();
      expect(CustomLogger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('sem detalheA correspondente'));
      expect(sftpService.moveToBackup).toHaveBeenCalledWith('retorno.ret', SftpBackupFolder.RetornoSuccess, 'RAW');
    });

    it('rejeição devolvida no lote de outra conta (CETT) => busca o pagamento também pelo número do documento enviado', async () => {
      // Retorno real smtr_prefeiturarj_21102026_150623.ret: a Caixa devolveu as rejeições da remessa NSA 1268 (conta
      // rotativo) em lotes com a conta CETT; só o número do documento identifica o pagamento.
      const loteCett = makeLote('00', [makeRegistro('ANHO', '12345678901', 592.2, 318986)]);
      loteCett.headerLote.numeroConta = { value: '000600071083' };
      parseMock.mockReturnValue({ lotes: [loteCett] });
      detalheAService.getDetalheARetorno.mockResolvedValue([{ id: 368932 } as any]);
      opaService.getHistorico.mockResolvedValue([makeHistorico(608745, StatusRemessaEnum.PreparadoParaEnvio)]);

      await service.salvarRetorno(cnab);

      expect(detalheAService.getDetalheARetorno).toHaveBeenCalledWith(
        '12345678901', 592.2, new Date('2026-01-01'), '000600071083', 318986);
      expect(opaService.saveStatusHistorico).toHaveBeenCalledWith(
        expect.objectContaining({ id: 608745, motivoStatusRemessa: 'ANHO' }), StatusRemessaEnum.NaoEfetivado);
    });

    it('erro no processamento => loga error e move para o backup de falha', async () => {
      parseMock.mockReturnValue({ lotes: [makeLote('00', [makeRegistro('00')])] });
      detalheAService.getDetalheARetorno.mockRejectedValue(new Error('boom'));

      await service.salvarRetorno(cnab);

      expect(CustomLogger.prototype.error).toHaveBeenCalled();
      expect(sftpService.moveToBackup).toHaveBeenCalledWith('retorno.ret', SftpBackupFolder.RetornoFailure, 'RAW');
    });
  });
  describe('1º retorno (BD) nunca paga e retorno duplicado não finaliza', () => {
    const cnab = { name: 'retorno.ret', content: 'RAW' };

    it('AguardandoPagamento + "BD" repetido => continua AguardandoPagamento (não vira Efetivado)', async () => {
      const historico = makeHistorico(10, StatusRemessaEnum.AguardandoPagamento);
      opaService.getHistorico.mockResolvedValue([historico]);

      await atualizar(makeLote('00'), makeRegistro('BD'), { id: 1 });

      expect(opaService.saveStatusHistorico).not.toHaveBeenCalled();
      expect(historico.statusRemessa).toBe(StatusRemessaEnum.AguardandoPagamento);
    });

    it('o mesmo arquivo "BD" processado duas vezes: 1ª => Aguardando, 2ª não muda; só o "00" do 2º retorno paga', async () => {
      const historico = makeHistorico(10, StatusRemessaEnum.PreparadoParaEnvio);
      opaService.getHistorico.mockResolvedValue([historico]);
      detalheAService.getDetalheARetorno.mockResolvedValue([{ id: 1 } as any]);

      parseMock.mockReturnValue({ lotes: [makeLote('00', [makeRegistro('BD')])] });
      await service.salvarRetorno(cnab);
      expect(historico.statusRemessa).toBe(StatusRemessaEnum.AguardandoPagamento);

      await service.salvarRetorno(cnab); // mesmo arquivo de novo
      expect(historico.statusRemessa).toBe(StatusRemessaEnum.AguardandoPagamento);

      parseMock.mockReturnValue({ lotes: [makeLote('00', [makeRegistro('00')])] });
      await service.salvarRetorno({ name: 'retorno2.ret', content: 'RAW2' });
      expect(historico.statusRemessa).toBe(StatusRemessaEnum.Efetivado);
    });
  });

  describe('trava contra processamento simultâneo do retorno', () => {
    it('enquanto um arquivo é processado, não lê outro e ignora um segundo salvarRetorno', async () => {
      let liberar: () => void = () => undefined;
      detalheAService.getDetalheARetorno.mockImplementation(() => new Promise((resolve) => { liberar = () => resolve([]); }));
      parseMock.mockReturnValue({ lotes: [makeLote('00', [makeRegistro('BD')])] });

      const primeiro = service.salvarRetorno({ name: 'grande.ret', content: 'RAW' });
      await Promise.resolve();

      expect(await service.lerRetornoSftp()).toBeNull();
      expect(sftpService.getFirstRetornoPagamento).not.toHaveBeenCalled();

      await service.salvarRetorno({ name: 'grande.ret', content: 'RAW' }); // mesmo arquivo, em paralelo
      expect(detalheAService.getDetalheARetorno).toHaveBeenCalledTimes(1);

      liberar();
      await primeiro;
      expect(sftpService.moveToBackup).toHaveBeenCalledTimes(1);

      sftpService.getFirstRetornoPagamento.mockResolvedValue(null);
      await service.lerRetornoSftp(); // trava liberada
      expect(sftpService.getFirstRetornoPagamento).toHaveBeenCalledTimes(1);
    });

    it('a trava é liberada mesmo quando o processamento falha', async () => {
      parseMock.mockReturnValue({ lotes: [makeLote('00', [makeRegistro('BD')])] });
      detalheAService.getDetalheARetorno.mockRejectedValue(new Error('boom'));
      await service.salvarRetorno({ name: 'a.ret', content: 'RAW' });

      sftpService.getFirstRetornoPagamento.mockResolvedValue(null);
      await service.lerRetornoSftp();
      expect(sftpService.getFirstRetornoPagamento).toHaveBeenCalled();
    });
  });

  describe('transferência Arrecadação (ADR 0026, ARR-34, ARR-36)', () => {
    const lote = (numeroConta: string, registros: any[]) =>
      ({ headerLote: { numeroConta: { value: numeroConta }, ocorrencias: { value: '00'.padEnd(10, ' ') } }, registros }) as any;

    it('a transfer line goes to the transfer return and never reaches the payee matching; payee lines go on as before', async () => {
      const transferencia = makeRegistro('00', '546037000110', 1000, 55);
      const favorecido = makeRegistro('00');
      parseMock.mockReturnValue({ lotes: [lote('000611112222', [transferencia]), lote('000600071084', [favorecido])] });
      transferenciaRetorno.tratarRegistro.mockImplementation(async (_conta: string, registro: any) => {
        await Promise.resolve();
        return registro === transferencia;
      });
      detalheAService.getDetalheARetorno.mockResolvedValue([]);

      await service.salvarRetorno({ name: 'r.ret', content: 'x' });

      expect(transferenciaRetorno.tratarRegistro).toHaveBeenCalledWith('000611112222', transferencia, '00        ');
      expect(transferenciaRetorno.tratarRegistro).toHaveBeenCalledWith('000600071084', favorecido, '00        ');
      expect(detalheAService.getDetalheARetorno).toHaveBeenCalledTimes(1);
      expect(detalheAService.getDetalheARetorno.mock.calls[0][0]).toBe('55032451720');
      expect(sftpService.moveToBackup).toHaveBeenCalledWith('r.ret', SftpBackupFolder.RetornoSuccess, 'x');
    });
  });
});
