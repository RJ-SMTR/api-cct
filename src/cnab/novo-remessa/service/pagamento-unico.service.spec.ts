import * as bcrypt from 'bcryptjs';
import { HeaderName } from 'src/cnab/enums/pagamento/header-arquivo-status.enum';
import { PagamentoUnicoService } from './pagamento-unico.service';

const naoAgrupada = {
  id: 1, operadora: 'FAVORECIDO A', cpfCnpj: '111', idOperadora: '900', consorcio: 'STPC', dataOrdem: '2026-11-10', valor: 100,
  agrupadoId: null, agrupadoPaiId: null, dataPagamento: null, status: null, motivo: null, temDetalhe: false,
  cadastros: 1, bloqueado: false, semDadosBancarios: false, usuarioCpfId: 7, usuarioCodigoId: 7, temIrmaAtiva: false,
};

function montar(aberta = { arquivos: 0, pagamentosUnicos: 0, outrosPagamentos: 0 }) {
  const repository = {
    consultarRemessaAberta: jest.fn().mockResolvedValue(aberta),
    listarLinhas: jest.fn().mockResolvedValue([naoAgrupada]),
    agrupar: jest.fn(),
    listarPreparados: jest.fn().mockResolvedValue([]),
    limparPreparo: jest.fn(),
  };
  const remessa = { prepararRemessa: jest.fn(), gerarCnabText: jest.fn().mockResolvedValue([{ name: '', content: 'x' }]), enviarRemessa: jest.fn() };
  const pagador = { getAllPagador: jest.fn().mockResolvedValue({ cett: { id: 2 } }) };
  const users = { findOne: jest.fn().mockResolvedValue({ password: bcrypt.hashSync('segredo-de-teste', 4) }) };
  const service = new PagamentoUnicoService(repository as any, remessa as any, pagador as any, users as any);
  return { service, repository, remessa };
}

// O CustomLogger usa este valor para o horário; no app quem o define é o main.ts.
(global as any).__localTzOffset = (global as any).__localTzOffset ?? 0;

describe('PagamentoUnicoService', () => {
  it('prepara: agrupa com o pagador CETT e prepara o remessa de pagamento único', async () => {
    const { service, repository, remessa } = montar();
    await service.preparar('2026-11-10', '2026-11-10', [], 1);
    expect(repository.agrupar).toHaveBeenCalledWith('2026-11-10', '2026-11-10', expect.any(String), 2, []);
    const [inicio, fim, , modais, pagamentoUnico] = remessa.prepararRemessa.mock.calls[0];
    expect([inicio.toISOString().slice(0, 10), fim.toISOString().slice(0, 10)]).toEqual(['2026-11-10', '2026-11-10']);
    expect(modais).toEqual(['STPC', 'STPL', 'TEC']);
    expect(pagamentoUnico).toBe(true);
  });

  it('não prepara com outra remessa de modais aberta', async () => {
    const { service, repository } = montar({ arquivos: 1, pagamentosUnicos: 0, outrosPagamentos: 3 });
    await expect(service.preparar('2026-11-10', '2026-11-10', [], 1)).rejects.toMatchObject({ status: 409 });
    expect(repository.agrupar).not.toHaveBeenCalled();
  });

  it('não gera nem limpa quando a remessa aberta tem outros pagamentos', async () => {
    const { service, repository, remessa } = montar({ arquivos: 1, pagamentosUnicos: 1, outrosPagamentos: 1 });
    await expect(service.gerarRemessa()).rejects.toMatchObject({ status: 409 });
    await expect(service.limparPreparo()).rejects.toMatchObject({ status: 409 });
    expect(remessa.gerarCnabText).not.toHaveBeenCalled();
    expect(repository.limparPreparo).not.toHaveBeenCalled();
  });

  it('não envia com senha errada', async () => {
    const { service, remessa } = montar({ arquivos: 1, pagamentosUnicos: 1, outrosPagamentos: 0 });
    await expect(service.enviarParaBanco('errada', 1)).rejects.toMatchObject({ status: 422 });
    expect(remessa.enviarRemessa).not.toHaveBeenCalled();
  });

  it('informa falha quando o SFTP não recebe o arquivo', async () => {
    const { service, remessa } = montar({ arquivos: 1, pagamentosUnicos: 1, outrosPagamentos: 0 });
    await expect(service.enviarParaBanco('segredo-de-teste', 1)).rejects.toMatchObject({ status: 502 });
    expect(remessa.enviarRemessa).toHaveBeenCalledWith(expect.any(Array), HeaderName.MODAL);
  });

  it('envia com a senha certa', async () => {
    const { service, remessa } = montar({ arquivos: 1, pagamentosUnicos: 1, outrosPagamentos: 0 });
    remessa.enviarRemessa.mockImplementation((lista: any[]) => lista.forEach((c) => (c.name = 'remessa.rem')));
    await expect(service.enviarParaBanco('segredo-de-teste', 1)).resolves.toEqual({ enviados: 1, arquivos: ['remessa.rem'] });
  });
});
