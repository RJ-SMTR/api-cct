import { ExecutionContext, INestApplication, VersioningType } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { RolesGuard } from 'src/roles/roles.guard';
import * as request from 'supertest';
import { DashboardPagamentosService } from '../service/dashboard-pagamentos.service';
import { ProximoPagamentoService } from '../service/proximo-pagamento.service';
import { DashboardPagamentosController } from './dashboard-pagamentos.controller';

describe('DashboardPagamentosController', () => {
  let app: INestApplication;
  const proximo = { proximoPagamento: jest.fn().mockResolvedValue({ contas: [] }), salvarDesconto: jest.fn().mockResolvedValue({}) };

  beforeAll(async () => {
    const liberado = { canActivate: (contexto: ExecutionContext) => Boolean(contexto) };
    const modulo = await Test.createTestingModule({
      controllers: [DashboardPagamentosController],
      providers: [
        { provide: DashboardPagamentosService, useValue: {} },
        { provide: ProximoPagamentoService, useValue: proximo },
      ],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue(liberado)
      .overrideGuard(RolesGuard)
      .useValue(liberado)
      .compile();
    app = modulo.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
  });

  afterAll(() => app.close());

  it('shows the next payment, but discounts are no longer edited here', async () => {
    await request(app.getHttpServer()).get('/v1/dashboard/pagamentos/proximo-pagamento').expect(200);

    await request(app.getHttpServer()).put('/v1/dashboard/pagamentos/proximo-pagamento/desconto').send({ data: '2026-12-15', conta: 'bilhetagem', grupo: 'VLT', valorFinal: 1 }).expect(404);

    expect(proximo.salvarDesconto).not.toHaveBeenCalled();
  });
});
