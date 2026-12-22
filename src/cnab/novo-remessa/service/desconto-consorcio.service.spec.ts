import { HttpException } from '@nestjs/common';
import { CriarDescontoConsorcioDto } from '../dto/desconto-consorcio.dto';
import { DescontoConsorcioRepository, VersaoDesconto } from '../repository/desconto-consorcio.repository';
import { DescontoConsorcioService } from './desconto-consorcio.service';

const USUARIO = 7;

const versao = (parcial: Partial<VersaoDesconto> = {}): VersaoDesconto => ({
  id: 1,
  descontoId: 1,
  consorcio: 'Intersul',
  efeito: 'retido',
  forma: 'percentual',
  quantia: '5.00',
  descritivo: 'Desconto judicial',
  cicloInicio: '2026-12-11',
  cicloFim: null,
  encerrado: false,
  criadoEm: new Date('2026-12-10T12:00:00Z'),
  criadoPor: 'Pessoa Teste',
  ...parcial,
});

// Ciclos: sexta 11/12 a segunda 14/12; terça 15/12 a quinta 17/12; sexta 18/12 a segunda 21/12.
const dto = (parcial: Record<string, unknown> = {}) => ({ consorcio: 'Intersul', efeito: 'retido', forma: 'percentual', quantia: 5, descritivo: 'Desconto judicial', cicloInicio: '2026-12-15', ...parcial } as CriarDescontoConsorcioDto);

describe('DescontoConsorcioService', () => {
  let repository: jest.Mocked<Pick<DescontoConsorcioRepository, 'vigentes' | 'ultimasVersoes' | 'versoes' | 'inserir' | 'temPagamentoEnviado'>>;
  let service: DescontoConsorcioService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-16T15:00:00Z'));
    repository = {
      vigentes: jest.fn().mockResolvedValue([]),
      ultimasVersoes: jest.fn().mockResolvedValue([]),
      versoes: jest.fn().mockResolvedValue([versao()]),
      inserir: jest.fn().mockImplementation((nova) => Promise.resolve(versao({ ...nova, id: 9, descontoId: nova.descontoId ?? 9, quantia: Number(nova.quantia).toFixed(2) }))),
      temPagamentoEnviado: jest.fn().mockResolvedValue(false),
    };
    service = new DescontoConsorcioService(repository as unknown as DescontoConsorcioRepository);
  });

  afterEach(() => jest.useRealTimers());

  const esperarErro = async (promessa: Promise<unknown>, status: number) => {
    const erro = await promessa.then(
      () => null,
      (e) => e,
    );
    expect(erro).toBeInstanceOf(HttpException);
    expect(erro.getStatus()).toBe(status);
    expect(erro.getResponse().error).toEqual(expect.any(String));
    expect(repository.inserir).not.toHaveBeenCalled();
  };

  describe('criar', () => {
    it('stores the discount with author, trimmed description and cycles aligned to their first day', async () => {
      const criado = await service.criar(dto({ descritivo: '  Desconto judicial ', cicloInicio: '2026-12-16', cicloFim: '2026-12-20' }), USUARIO);

      expect(repository.inserir).toHaveBeenCalledWith({
        descontoId: null,
        consorcio: 'Intersul',
        efeito: 'retido',
        forma: 'percentual',
        quantia: 5,
        descritivo: 'Desconto judicial',
        cicloInicio: '2026-12-15',
        cicloFim: '2026-12-18',
        encerrado: false,
        usuarioId: USUARIO,
      });
      expect(criado).toMatchObject({ descontoId: 9, quantia: 5, cicloInicio: '2026-12-15' });
    });

    it.each([
      ['percentual', 0.01],
      ['percentual', 99.99],
      ['percentual', 1.15],
      ['valor', 0.01],
      ['valor', 1234567.89],
    ])('accepts %s %p', async (forma, quantia) => {
      await expect(service.criar(dto({ forma, quantia }), USUARIO)).resolves.toMatchObject({ forma, quantia });
    });

    it.each([
      ['a percentage of zero', { quantia: 0 }],
      ['a negative percentage', { quantia: -5 }],
      ['a percentage of 100', { quantia: 100 }],
      ['a percentage with 3 decimals', { quantia: 5.125 }],
      ['an amount below R$ 0.01', { forma: 'valor', quantia: 0 }],
      ['an amount with 3 decimals', { forma: 'valor', quantia: 10.005 }],
      ['an amount larger than the column', { forma: 'valor', quantia: 1e12 }],
      ['an amount that is not a number', { quantia: '5' }],
      ['an empty description', { descritivo: '   ' }],
      ['a description over 200 characters', { descritivo: 'a'.repeat(201) }],
      ['a missing description', { descritivo: undefined }],
      ['an unknown consortium', { consorcio: 'Outro' }],
      ['a modal', { consorcio: 'STPC' }],
      ['an unknown form', { forma: 'parcela' }],
      ['an unknown effect', { efeito: 'outro' }],
      ['a separate debit outside Intersul', { consorcio: 'VLT', efeito: 'debito_a_parte' }],
      ['a last cycle before the first', { cicloFim: '2026-12-14' }],
      ['a missing first cycle', { cicloInicio: undefined }],
      ['a date that does not exist', { cicloInicio: '2026-02-30' }],
      ['an invalid last cycle', { cicloFim: 'amanhã' }],
    ])('answers 400 to %s', async (_caso, parcial) => {
      await esperarErro(service.criar(dto(parcial), USUARIO), 400);
    });

    it('accepts every consortium of the screen, including JAE and Metrô', async () => {
      for (const consorcio of ['GTU', 'Intersul', 'Internorte', 'JAE', 'MobiRio', 'Santa Cruz', 'Transcarioca', 'TUSE', 'VLT', 'Metrô']) {
        await expect(service.criar(dto({ consorcio, efeito: 'retido' }), USUARIO)).resolves.toMatchObject({ consorcio });
      }
    });

    it('refuses a modal as consortium', async () => {
      await esperarErro(service.criar(dto({ consorcio: 'STPC' }), USUARIO), 400);
    });


    it('accepts a description of 200 characters, the separate debit for Intersul and a single cycle', async () => {
      const entrada = dto({ descritivo: 'a'.repeat(200), efeito: 'debito_a_parte', cicloFim: '2026-12-15' });

      await expect(service.criar(entrada, USUARIO)).resolves.toMatchObject({ efeito: 'debito_a_parte', cicloFim: '2026-12-15' });
    });

    it('answers 409 when a cycle of the discount was already sent, checking up to the last day of the last cycle', async () => {
      repository.temPagamentoEnviado.mockResolvedValue(true);

      await esperarErro(service.criar(dto({ cicloFim: '2026-12-18' }), USUARIO), 409);
      expect(repository.temPagamentoEnviado).toHaveBeenCalledWith('Intersul', '2026-12-15', '2026-12-21');
    });
  });

  describe('alterar', () => {
    it('adds a version to the same discount and consortium', async () => {
      await service.alterar(1, dto({ quantia: 6, cicloInicio: '2026-12-18', consorcio: 'VLT' }), USUARIO);

      expect(repository.inserir).toHaveBeenCalledWith(expect.objectContaining({ descontoId: 1, consorcio: 'Intersul', quantia: 6, cicloInicio: '2026-12-18', encerrado: false, usuarioId: USUARIO }));
    });

    it('answers 409 when any cycle from the change on was already sent, even after its last cycle', async () => {
      repository.temPagamentoEnviado.mockResolvedValue(true);

      await esperarErro(service.alterar(1, dto({ cicloFim: '2026-12-15' }), USUARIO), 409);
      expect(repository.temPagamentoEnviado).toHaveBeenCalledWith('Intersul', '2026-12-15', null);
    });

    it('validates the data like the creation', async () => {
      await esperarErro(service.alterar(1, dto({ quantia: 100 }), USUARIO), 400);
    });

    it('answers 400 for an ended discount and 404 for an unknown one', async () => {
      repository.versoes.mockResolvedValue([versao({ encerrado: true })]);
      await esperarErro(service.alterar(1, dto(), USUARIO), 400);

      repository.versoes.mockResolvedValue([]);
      await esperarErro(service.alterar(99, dto(), USUARIO), 404);
    });
  });

  describe('encerrar', () => {
    it('adds an ended version from the given cycle, keeping the data of the discount', async () => {
      await service.encerrar(1, { aPartirDe: '2026-12-19' }, USUARIO);

      expect(repository.inserir).toHaveBeenCalledWith({
        descontoId: 1,
        consorcio: 'Intersul',
        efeito: 'retido',
        forma: 'percentual',
        quantia: '5.00',
        descritivo: 'Desconto judicial',
        cicloInicio: '2026-12-18',
        cicloFim: null,
        encerrado: true,
        usuarioId: USUARIO,
      });
    });

    it('answers 409 when a cycle from the end on was already sent', async () => {
      repository.temPagamentoEnviado.mockResolvedValue(true);

      await esperarErro(service.encerrar(1, { aPartirDe: '2026-12-15' }, USUARIO), 409);
    });

    it('answers 400 for an invalid date or a discount already ended, and 404 for an unknown one', async () => {
      await esperarErro(service.encerrar(1, { aPartirDe: '' }, USUARIO), 400);

      repository.versoes.mockResolvedValue([versao({ encerrado: true })]);
      await esperarErro(service.encerrar(1, { aPartirDe: '2026-12-18' }, USUARIO), 400);

      repository.versoes.mockResolvedValue([]);
      await esperarErro(service.encerrar(99, { aPartirDe: '2026-12-18' }, USUARIO), 404);
    });
  });

  describe('listar', () => {
    it('shows the newest version, what is valid in the current cycle and the situation', async () => {
      const alterado = versao({ id: 2, quantia: '6.00', cicloInicio: '2026-12-18' });
      const programado = versao({ id: 3, descontoId: 3, cicloInicio: '2026-12-18' });
      const encerrado = versao({ id: 5, descontoId: 4, encerrado: true });
      const vencido = versao({ id: 6, descontoId: 6, cicloFim: '2026-12-11' });
      repository.vigentes.mockResolvedValue([versao()]);
      repository.ultimasVersoes.mockResolvedValue([alterado, programado, encerrado, vencido]);

      const lista = await service.listar();

      expect(repository.vigentes).toHaveBeenCalledWith('2026-12-15');
      expect(lista.map((d) => [d.descontoId, d.quantia, d.situacao, d.vigente?.quantia ?? null])).toEqual([
        [1, 6, 'vigente', 5],
        [3, 5, 'programado', null],
        [4, 5, 'encerrado', null],
        [6, 5, 'encerrado', null],
      ]);
    });

    it('keeps as scheduled a future discount that already has its ending, until no cycle is left', async () => {
      const inicio = versao({ cicloInicio: '2026-12-18' });
      repository.ultimasVersoes.mockResolvedValue([versao({ id: 2, cicloInicio: '2026-12-22', encerrado: true })]);
      repository.versoes.mockResolvedValue([versao({ id: 2, cicloInicio: '2026-12-22', encerrado: true }), inicio]);
      expect((await service.listar())[0].situacao).toBe('programado');

      repository.ultimasVersoes.mockResolvedValue([versao({ id: 2, cicloInicio: '2026-12-18', encerrado: true })]);
      repository.versoes.mockResolvedValue([versao({ id: 2, cicloInicio: '2026-12-18', encerrado: true }), inicio]);
      expect((await service.listar())[0].situacao).toBe('encerrado');
    });
  });

  describe('historico', () => {
    it('lists the versions from newest to oldest, with author and date', async () => {
      repository.versoes.mockResolvedValue([versao({ id: 2, quantia: '6.00' }), versao()]);

      const historico = await service.historico(1);

      expect(historico.map((v) => [v.id, v.quantia])).toEqual([
        [2, 6],
        [1, 5],
      ]);
      expect(historico[1]).toMatchObject({ criadoPor: 'Pessoa Teste', criadoEm: new Date('2026-12-10T12:00:00Z') });
    });

    it('answers 404 for an unknown discount', async () => {
      repository.versoes.mockResolvedValue([]);

      await esperarErro(service.historico(99), 404);
    });
  });
});
