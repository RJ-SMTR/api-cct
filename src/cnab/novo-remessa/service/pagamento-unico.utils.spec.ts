import { classificarPagamentoUnico, IPagamentoUnicoLinha, validarPreparoPagamentoUnico } from './pagamento-unico.utils';

const linha = (dados: Partial<IPagamentoUnicoLinha> = {}): IPagamentoUnicoLinha => ({
  id: 1,
  operadora: 'FAVORECIDO A',
  cpfCnpj: '111',
  idOperadora: '900',
  consorcio: 'STPC',
  dataOrdem: '2026-11-10',
  valor: 100,
  agrupadoId: null,
  agrupadoPaiId: null,
  dataPagamento: null,
  status: null,
  motivo: null,
  temDetalhe: false,
  cadastros: 1,
  bloqueado: false,
  semDadosBancarios: false,
  usuarioCpfId: 7,
  usuarioCodigoId: 7,
  temIrmaAtiva: false,
  ...dados,
});

const rejeitada = (dados: Partial<IPagamentoUnicoLinha> = {}) =>
  linha({ id: 2, cpfCnpj: '222', agrupadoId: 50, dataPagamento: '2026-11-10', status: 4, motivo: '02', temDetalhe: true, ...dados });

const HOJE = '2026-12-03';

describe('classificarPagamentoUnico', () => {
  it('inclui no preparo a linha não agrupada com cadastro completo', () => {
    expect(classificarPagamentoUnico(linha())).toMatchObject({ situacao: 'naoAgrupado', entraNoPreparo: true, impedimento: null, bloqueio: null });
  });

  it.each([
    [{ cadastros: 0, usuarioCpfId: null }, 'Nenhum usuário com este CPF/CNPJ'],
    [{ bloqueado: true }, 'Usuário bloqueado'],
    [{ semDadosBancarios: true }, 'Dados bancários incompletos'],
    [{ valor: 0 }, 'Valor zerado'],
  ])('deixa de fora o que a procedure ignora: %p', (dados, impedimento) => {
    expect(classificarPagamentoUnico(linha(dados))).toMatchObject({ entraNoPreparo: false, impedimento });
  });

  it('bloqueia quando o código de permissão é de outro usuário', () => {
    expect(classificarPagamentoUnico(linha({ usuarioCodigoId: 8 })).bloqueio).toContain('código de permissão');
  });

  it('não repaga o que está em andamento', () => {
    expect(classificarPagamentoUnico(linha({ agrupadoId: 1, status: 1, temDetalhe: true }))).toMatchObject({
      situacao: 'emAndamento',
      entraNoPreparo: false,
      podeRepagar: false,
    });
  });

  it('só repaga rejeitada que ainda não teve outra tentativa', () => {
    expect(classificarPagamentoUnico(rejeitada())).toMatchObject({ podeRepagar: true, entraNoPreparo: false });
    expect(classificarPagamentoUnico(rejeitada({ agrupadoPaiId: 60 })).podeRepagar).toBe(false);
    expect(classificarPagamentoUnico(rejeitada({ temIrmaAtiva: true })).podeRepagar).toBe(false);
  });
});

describe('validarPreparoPagamentoUnico', () => {
  it('aceita não agrupadas e rejeitadas escolhidas', () => {
    expect(validarPreparoPagamentoUnico([linha(), rejeitada()], [2], HOJE)).toBeNull();
  });

  it('recusa período sem nada a preparar (rejeitada só entra se for escolhida)', () => {
    expect(validarPreparoPagamentoUnico([rejeitada()], [], HOJE)).toContain('Não há pagamento único');
  });

  it('recusa id que não está rejeitado', () => {
    expect(validarPreparoPagamentoUnico([linha()], [1], HOJE)).toContain('não podem ser pagas de novo: 1');
  });

  it('recusa duas rejeitadas iguais', () => {
    expect(validarPreparoPagamentoUnico([rejeitada(), rejeitada({ id: 3, agrupadoId: 51 })], [2, 3], HOJE)).toContain('repetidas');
  });

  it('recusa quando há cadastro ambíguo entre as linhas incluídas', () => {
    expect(validarPreparoPagamentoUnico([linha({ cadastros: 2 })], [], HOJE)).toContain('Corrija o cadastro');
  });

  it('recusa quando a procedure juntaria a linha nova a um agrupado de hoje que já andou', () => {
    const pagaHoje = linha({ id: 9, agrupadoId: 70, dataPagamento: HOJE, status: 3, temDetalhe: true });
    expect(validarPreparoPagamentoUnico([linha(), pagaHoje], [], HOJE)).toContain('agrupamento de hoje');
  });
});
