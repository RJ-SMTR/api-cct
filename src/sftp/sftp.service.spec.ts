import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SftpService } from './sftp.service';
import { SftpClientService } from './sftp-client/sftp-client.service';
import { SettingsService } from 'src/settings/settings.service';

describe('SftpService.submitCnabRemessa', () => {
  let service: SftpService;
  let sftpClient: { resetConnection: jest.Mock; upload: jest.Mock };
  let configGet: jest.Mock;

  beforeEach(async () => {
    configGet = jest.fn().mockReturnValue(false);
    sftpClient = {
      resetConnection: jest.fn().mockResolvedValue(undefined),
      upload: jest.fn().mockResolvedValue(undefined),
    };

    const module = await Test.createTestingModule({
      providers: [
        SftpService,
        { provide: SftpClientService, useValue: sftpClient },
        { provide: SettingsService, useValue: {} },
        {
          provide: ConfigService,
          useValue: { getOrThrow: jest.fn().mockReturnValue('x'), get: configGet },
        },
      ],
    }).compile();

    service = module.get(SftpService);
  });

  it('retorna um path preenchido quando o upload da certo', async () => {
    const path = await service.submitCnabRemessa('conteudo cnab');
    expect(path).not.toBe('');
    expect(sftpClient.upload).toHaveBeenCalled();
  });

  it('envia pra /backup/remessa e grava a copia datada fora do modo teste', async () => {
    const path = await service.submitCnabRemessa('conteudo cnab');
    expect(path.startsWith('/backup/remessa/')).toBe(true);
    expect(path.startsWith('/backup/remessa-teste/')).toBe(false);
    expect(sftpClient.upload).toHaveBeenCalledTimes(2);
  });

  it('no modo teste envia so pra /backup/remessa-teste, sem copia de backup', async () => {
    configGet.mockReturnValue(true);
    const path = await service.submitCnabRemessa('conteudo cnab');
    expect(path.startsWith('/backup/remessa-teste/')).toBe(true);
    expect(sftpClient.upload).toHaveBeenCalledTimes(1);
  });

  it('retorna string vazia (nao um path fantasma) quando o upload falha', async () => {
    sftpClient.upload.mockRejectedValueOnce(new Error('isDate is not a function'));
    const path = await service.submitCnabRemessa('conteudo cnab');
    expect(path).toBe('');
  });
});

describe('SftpService.enviarRemessaOuFalhar', () => {
  let service: SftpService;
  let sftpClient: { resetConnection: jest.Mock; upload: jest.Mock; exists: jest.Mock };
  let configGet: jest.Mock;

  beforeEach(async () => {
    configGet = jest.fn().mockReturnValue(false);
    sftpClient = {
      resetConnection: jest.fn().mockResolvedValue(undefined),
      upload: jest.fn().mockResolvedValue(undefined),
      exists: jest.fn().mockResolvedValue(false),
    };
    const module = await Test.createTestingModule({
      providers: [
        SftpService,
        { provide: SftpClientService, useValue: sftpClient },
        { provide: SettingsService, useValue: {} },
        { provide: ConfigService, useValue: { getOrThrow: jest.fn().mockReturnValue('x'), get: configGet } },
      ],
    }).compile();
    service = module.get(SftpService);
    jest.spyOn(service as any, 'esperar').mockResolvedValue(undefined);
  });

  it('uploads to the bank folder plus the dated backup and returns the path', async () => {
    const path = await service.enviarRemessaOuFalhar('conteudo cnab');
    expect(path).toMatch(/^\/backup\/remessa\/smtr_prefeiturarj_\d{6}_\d{6}\.rem$/);
    expect(sftpClient.upload).toHaveBeenCalledTimes(2);
    expect(sftpClient.upload.mock.calls[0][1]).toBe(path);
  });

  it('throws when the main upload fails, instead of returning an empty path', async () => {
    sftpClient.upload.mockRejectedValueOnce(new Error('connection reset'));
    await expect(service.enviarRemessaOuFalhar('conteudo cnab')).rejects.toThrow('connection reset');
    expect(sftpClient.upload).toHaveBeenCalledTimes(1);
  });

  it('throws when it cannot connect', async () => {
    sftpClient.resetConnection.mockRejectedValue(new Error('auth failed'));
    await expect(service.enviarRemessaOuFalhar('conteudo cnab')).rejects.toThrow(/conectar/);
    expect(sftpClient.upload).not.toHaveBeenCalled();
  });

  it('returns the path when only the backup copy fails: the bank already has the file', async () => {
    sftpClient.upload.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disk full'));
    const path = await service.enviarRemessaOuFalhar('conteudo cnab');
    expect(path.startsWith('/backup/remessa/')).toBe(true);
  });

  it('never reuses the name of a file already there: waits and takes the next name', async () => {
    jest.spyOn(service as any, 'generateRemessaName').mockReturnValueOnce('smtr_prefeiturarj_211226_220000.rem').mockReturnValue('smtr_prefeiturarj_211226_220001.rem');
    sftpClient.exists.mockResolvedValueOnce('-').mockResolvedValue(false);
    const path = await service.enviarRemessaOuFalhar('conteudo cnab');
    expect(path).toBe('/backup/remessa/smtr_prefeiturarj_211226_220001.rem');
    expect(sftpClient.upload.mock.calls[0][1]).toBe(path);
  });

  it('gives up when every name it tries is taken', async () => {
    jest.spyOn(service as any, 'generateRemessaName').mockReturnValue('smtr_prefeiturarj_211226_220000.rem');
    sftpClient.exists.mockResolvedValue('-');
    await expect(service.enviarRemessaOuFalhar('conteudo cnab')).rejects.toThrow(/nome/);
    expect(sftpClient.upload).not.toHaveBeenCalled();
  });

  it('in test mode sends only to the test folder', async () => {
    configGet.mockReturnValue(true);
    const path = await service.enviarRemessaOuFalhar('conteudo cnab');
    expect(path.startsWith('/backup/remessa-teste/')).toBe(true);
    expect(sftpClient.upload).toHaveBeenCalledTimes(1);
  });
});
