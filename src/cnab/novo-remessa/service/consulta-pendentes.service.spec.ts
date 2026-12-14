import { HttpException, HttpStatus } from '@nestjs/common';
import { ConsultaPendentesService } from './consulta-pendentes.service';

/** Consulta das pendências antes do preparo. */
describe('ConsultaPendentesService', () => {
  const PERIODO = { dataInicio: '2026-01-01', dataFim: '2026-11-27' };

  function montar() {
    const repository = { consultar: jest.fn().mockResolvedValue([]), consultarGratuidade: jest.fn().mockResolvedValue([]), consultarGuardadores: jest.fn().mockResolvedValue([]) };
    const favorecido = { exigirApto: jest.fn() };
    return { repository, favorecido, service: new ConsultaPendentesService(repository as any, favorecido as any) };
  }

  it('consulta todos ou só o permissionário escolhido', async () => {
    const t = montar();
    await t.service.consultar(PERIODO, false);
    expect(t.repository.consultar).toHaveBeenLastCalledWith('2026-01-01', '2026-11-27', undefined);
    await t.service.consultar({ ...PERIODO, userId: '436' }, false);
    expect(t.repository.consultar).toHaveBeenLastCalledWith('2026-01-01', '2026-11-27', 436);
  });

  it('na gratuidade usa a consulta de gratuidade', async () => {
    const t = montar();
    await t.service.consultar({ ...PERIODO, userId: '436' }, true);
    expect(t.repository.consultarGratuidade).toHaveBeenCalledWith('2026-01-01', '2026-11-27', expect.any(String), 436);
    expect(t.repository.consultar).not.toHaveBeenCalled();
  });

  it('avisa por que o permissionário não pode ser preparado, sem deixar de consultar', async () => {
    const t = montar();
    t.favorecido.exigirApto.mockRejectedValue(new HttpException({ error: 'Este permissionário está bloqueado.' }, HttpStatus.UNPROCESSABLE_ENTITY));
    await expect(t.service.consultar({ ...PERIODO, userId: '436' }, false)).resolves.toEqual({ linhas: [], aviso: 'Este permissionário está bloqueado.' });
  });

  it('consulta os guardadores com a data de hoje e o escolhido', async () => {
    const t = montar();
    await t.service.consultarGuardadores({ ...PERIODO, userId: '2845' });
    expect(t.repository.consultarGuardadores).toHaveBeenCalledWith('2026-01-01', '2026-11-27', expect.any(String), 2845);
    expect(t.favorecido.exigirApto).toHaveBeenCalledWith(2845, 'guardadores');
  });

  it('recusa período invertido', async () => {
    const t = montar();
    await expect(t.service.consultar({ dataInicio: '2026-02-01', dataFim: '2026-01-01' }, false)).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });
    expect(t.repository.consultar).not.toHaveBeenCalled();
  });
});
