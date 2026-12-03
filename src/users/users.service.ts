import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { plainToClass } from 'class-transformer';
import { validate } from 'class-validator';
import { Request } from 'express';
import { InviteStatusEnum } from 'src/mail-history-statuses/mail-history-status.enum';
import { MailHistoryService } from 'src/mail-history/mail-history.service';
import { Role } from 'src/roles/entities/role.entity';
import { RoleEnum } from 'src/roles/roles.enum';
import { Status } from 'src/statuses/entities/status.entity';
import { StatusEnum } from 'src/statuses/statuses.enum';
import { isArrayContainEqual } from 'src/utils/array-utils';
import { CustomLogger } from 'src/utils/custom-logger';
import { HttpStatusMessage } from 'src/utils/enums/http-error-message.enum';
import { EntityCondition } from 'src/utils/types/entity-condition.type';
import { InvalidRows } from 'src/utils/types/invalid-rows.type';
import { PaginationOptions } from 'src/utils/types/pagination-options';
import { DeepPartial, FindManyOptions } from 'typeorm';
import * as path from 'path';
import * as xlsx from 'xlsx';
import { runWithWorkerTimeout, WorkerTimeoutError } from 'src/utils/worker-thread/run-with-worker-timeout';
import { CreateUserFileDto } from './dto/create-user-file.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { User } from './entities/user.entity';
import { ICreateUserFile } from './interfaces/create-user-file.interface';
import { IFileUser } from './interfaces/file-user.interface';
import { IFindUserPaginated } from './interfaces/find-user-paginated.interface';
import { IUserUploadResponse } from './interfaces/user-upload-response.interface';
import { FileUserMap } from './mappings/user-file.map';
import { UsersRepository } from './users.repository';
import { Nullable } from 'src/utils/types/nullable.type';
import { parseStringUpperUnaccent } from 'src/utils/string-utils';

export enum userUploadEnum {
  DUPLICATED_FIELD = 'Campo duplicado no arquivo de upload',
  FIELD_EXISTS = 'Campo existe no banco de dados',
}

// Points at the compiled sibling .js (nest-cli's default tsc builder writes dist/ for both
// start:dev and start:prod), so this resolves correctly in dev and prod; it is never hit in
// Jest, where runWithWorkerTimeout is mocked as a boundary (see users.service.spec.ts).
const WORKSHEET_PARSER_WORKER_PATH = path.join(__dirname, 'workers', 'worksheet-parser.worker.js');
const WORKSHEET_PARSER_TIMEOUT_MS = 10_000;

const AGENT_PRIVILEGED_EDITOR_EMAILS = new Set([
  'jessicasimas.smtr@gmail.com',
  'felipe.ribeiro@prefeitura.rio',
  'gabriel.guimaraes@prefeitura.rio',
  'matthew.araujo@prefeitura.rio',
  'williamfl2007@gmail.com',
  'bernardo.marcos64@gmail.com'
]);

/**
 * Campos do guardador que, editados por outra pessoa, exigem a lista de exceção. Os dados bancários ficam de fora: todo
 * administrador pode alterá-los (quem não é administrador não edita o cadastro de ninguém além do próprio).
 */
const AGENT_EXCEPTION_EDITABLE_FIELDS: Array<keyof User> = ['permitCode', 'phone'];

/** 0 = não administra cadastros; quanto maior, mais alto o perfil. */
const NIVEL_ADMINISTRATIVO: Partial<Record<RoleEnum, number>> = {
  [RoleEnum.admin]: 1,
  [RoleEnum.master]: 2,
  [RoleEnum.master_ti]: 3,
};

const nivelAdministrativo = (roleId?: number): number => NIVEL_ADMINISTRATIVO[roleId as RoleEnum] ?? 0;

@Injectable()
export class UsersService {
  private logger = new CustomLogger(UsersService.name, { timestamp: true });

  constructor(private usersRepository: UsersRepository, private mailHistoryService: MailHistoryService) {}

  async create(createProfileDto: CreateUserDto): Promise<User> {
    const createdUser = await this.usersRepository.create(createProfileDto);
    this.logger.log(`Usuário criado: ${createdUser.getLogInfo()}`);
    return createdUser;
  }

  async findMany(options: FindManyOptions<User>): Promise<User[]> {
    return await this.usersRepository.findMany(options);
  }

  async findManyByNormalizedCpf(cpf: string): Promise<User[]> {
    return await this.usersRepository.findManyByNormalizedCpf(cpf);
  }

  async findManyRegisteredUsers() {
    return await this.usersRepository.findManyRegisteredUsers();
  }

  async findManyWithPagination(
    paginationOptions: PaginationOptions | undefined,
    fields?: IFindUserPaginated,
  ): Promise<{ users: User[]; total: number }> {
    return await this.usersRepository.findManyWithPagination(paginationOptions, fields);
  }

  async findOne(fields: EntityCondition<User>): Promise<Nullable<User>> {
    return this.usersRepository.findOne({ where: fields });
  }

  async findOneWithAssociacoes(id: number): Promise<Nullable<User>> {
    return this.usersRepository.findOne({
      where: { id },
      relations: {
        following: {
          relatedUser: true,
        },
      },
    });
  }

  /**
   * @param id Valid user ID
   * @param logContext Upper method who called this one
   * @param requestUser Who is updating this data. Used to log properly.
   * @returns Updated user
   */
  async update(id: number, dataToUpdate: DeepPartial<User>, logContext?: string, requestUser?: DeepPartial<User>): Promise<User> {
    const safeDataToUpdate: DeepPartial<User> = {
      ...dataToUpdate,
    };

    const requesterId = Number(requestUser?.id);

    // Pela API (há requestUser) cada um edita o próprio cadastro; o de outra pessoa, só um administrador.
    // Chamadas internas (login, convite, troca de senha) não informam requestUser.
    if (requestUser) {
      await this.exigirPermissaoDeEdicao(Number(id), requesterId);
    }

    // Só o Admin Master TI (7) troca o perfil (role) de alguém, e nunca o próprio. Vale o perfil gravado no
    // banco, não o do token. Chamadas internas (sem requestUser) não passam por aqui.
    if (safeDataToUpdate.role !== undefined && Number.isFinite(requesterId) && requesterId > 0) {
      const [requesterAtual, alvo] = await Promise.all([this.findOne({ id: requesterId }), this.findOne({ id })]);
      const mudou = Number(safeDataToUpdate.role?.id) !== Number(alvo?.role?.id);
      if (mudou && (requesterAtual?.role?.id !== RoleEnum.master_ti || requesterId === Number(id))) {
        throw new HttpException({ error: 'Forbidden', message: 'roleEditForbidden' }, HttpStatus.FORBIDDEN);
      }
    }

    // Só master (0) e master_ti (7) podem alterar o código de permissão.
    if ('permitCode' in safeDataToUpdate && Number.isFinite(requesterId) && requesterId > 0) {
      const [requesterAtual, alvo] = await Promise.all([this.findOne({ id: requesterId }), this.findOne({ id })]);
      const roleId = Number(requesterAtual?.role?.id);
      const podeAlterarCodigo = roleId === RoleEnum.master || roleId === RoleEnum.master_ti;
      const mudou = String(safeDataToUpdate.permitCode ?? '').trim() !== String(alvo?.permitCode ?? '').trim();
      if (mudou && !podeAlterarCodigo) {
        throw new HttpException({ error: 'Forbidden', message: 'permitCodeEditForbidden' }, HttpStatus.FORBIDDEN);
      }
    }

    if (Number.isFinite(requesterId) && requesterId > 0) {
      const [requester, targetUser] = await Promise.all([
        this.findOne({ id: requesterId }),
        this.findOne({ id }),
      ]);

      const isTargetAgent = Number(targetUser?.role?.id) === RoleEnum.agentes;
      const isOwnUpdate = requesterId === Number(id);
      const requesterEmail = String(requester?.email || '').trim().toLowerCase();
      const hasAgentExceptionAccess =
        (Number(requester?.role?.id) === RoleEnum.admin || Number(requester?.role?.id) === RoleEnum.master || Number(requester?.role?.id) === RoleEnum.master_ti) &&
        AGENT_PRIVILEGED_EDITOR_EMAILS.has(requesterEmail);

      if (isTargetAgent && !isOwnUpdate && !hasAgentExceptionAccess) {
        AGENT_EXCEPTION_EDITABLE_FIELDS.forEach((field) => {
          if (field in safeDataToUpdate) {
            delete safeDataToUpdate[field];
          }
        });
      }
    }

    return this.usersRepository.update(id, safeDataToUpdate, logContext, requestUser);
  }

  /**
   * Edição do cadastro de terceiros: só Admin (1), Admin Master (0) e Admin Master TI (7), e nunca de uma conta
   * acima da própria. Sem isso, trocar a senha de um administrador daria o acesso dele a quem trocou.
   * Valem os perfis gravados no banco, não o do token.
   */
  private async exigirPermissaoDeEdicao(alvoId: number, solicitanteId: number): Promise<void> {
    const negar = () => new HttpException({ error: 'Forbidden', message: 'userEditForbidden' }, HttpStatus.FORBIDDEN);
    // findOne com id indefinido devolveria um usuário qualquer.
    if (!Number.isInteger(alvoId) || !Number.isInteger(solicitanteId)) {
      throw negar();
    }
    if (alvoId === solicitanteId) {
      return;
    }
    const [solicitante, alvo] = await Promise.all([this.findOne({ id: solicitanteId }), this.findOne({ id: alvoId })]);
    const nivelSolicitante = nivelAdministrativo(solicitante?.role?.id);
    if (nivelSolicitante === 0 || nivelSolicitante < nivelAdministrativo(alvo?.role?.id)) {
      throw negar();
    }
  }

  async findPermitCodeHistory(userId: number) {
    return this.usersRepository.findPermitCodeHistory(userId);
  }

  /**
   * Usuário dono do código: o atual (`permitCode`) ou, se não houver, o de um código antigo guardado no histórico.
   * Devolve `undefined` se nenhum usuário tem o código.
   */
  async findByAnyPermitCode(permitCode: string): Promise<User | undefined> {
    const atual = await this.usersRepository.findOne({ where: { permitCode } });
    return atual ?? (await this.usersRepository.findByHistoricPermitCode(permitCode));
  }

  /**
   * @throws `HttpException`
   */
  async getOne(fields: EntityCondition<User>): Promise<User> {
    return await this.usersRepository.getOne({ where: fields });
  }

  async getOneFromRequest(request: Request): Promise<User> {
    const userId = request?.user?.['id'];
    if (!userId) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            ...(!request.user && { loggedUser: 'loggedUserNotExists' }),
            ...(!userId && { loggedUser: 'loggedUserIdNotExists' }),
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    return await this.getOne({
      id: userId,
    });
  }

  // #region createFromFile

  async createFromFile(file: Express.Multer.File, requestUser?: DeepPartial<User>): Promise<IUserUploadResponse> {
    const reqUser = new User(requestUser);
    const worksheet = await this.getWorksheetFromFile(file);
    const fileUsers = await this.getUserFilesFromWorksheet(worksheet);
    const invalidUsers = fileUsers.filter((i) => Object.keys(i.errors).length > 0);
    const validUsers = fileUsers.filter((i) => Object.keys(i.errors).length === 0);

    if (invalidUsers.length > 0) {
      throw new HttpException(
        {
          error: {
            requestUser: reqUser.getLogInfo(),
            file: {
              message: 'invalidRows',
              headerMap: FileUserMap,
              uploadedUsers: validUsers.length,
              invalidUsers: invalidUsers.length,
              invalidRows: invalidUsers,
            },
          },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    for (const fileUser of validUsers) {
      const hash = await this.mailHistoryService.generateHash();
      const createdUser = await this.usersRepository.create({
        permitCode: String(fileUser.user.codigo_permissionario).replace("'", ''),
        email: fileUser.user.email,
        phone: fileUser.user.telefone,
        fullName: parseStringUpperUnaccent(fileUser.user.nome as string),
        cpfCnpj: fileUser.user.cpf,
        hash: hash,
        status: new Status(StatusEnum.register),
        role: new Role(RoleEnum.user),
      } as DeepPartial<User>);
      this.logger.log(`Usuario: ${createdUser.getLogInfo()} criado.`, 'createFromFile()');

      await this.mailHistoryService.create(
        {
          user: { id: createdUser.id },
          hash: hash,
          email: createdUser.email as string,
          inviteStatus: {
            id: InviteStatusEnum.queued,
          },
        },
        'UsersService.createFromFile()',
      );
    }

    const uploadedRows = validUsers.reduce(
      (part: DeepPartial<IFileUser>[], i) => [
        ...part,
        {
          row: i.row,
          user: { codigo_permissionario: i.user.codigo_permissionario },
        },
      ],
      [],
    );

    const result: IUserUploadResponse = {
      headerMap: FileUserMap,
      uploadedUsers: validUsers.length,
      invalidUsers: invalidUsers.length,
      invalidRows: invalidUsers,
      uploadedRows: uploadedRows,
    };
    this.logger.log(
      'Tarefa finalizada, resultado:\n' +
        JSON.stringify({
          requestUser: reqUser.getLogInfo(),
          ...result,
        }),
      'createFromFile()',
    );
    return result;
  }

  private async getWorksheetFromFile(file: Express.Multer.File): Promise<xlsx.WorkSheet> {
    if (!file) {
      throw new HttpException(
        {
          errors: {
            file: 'selectFile',
          },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    try {
      return await runWithWorkerTimeout<xlsx.WorkSheet>(
        WORKSHEET_PARSER_WORKER_PATH,
        file.buffer,
        WORKSHEET_PARSER_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof WorkerTimeoutError) {
        throw new HttpException(`Timeout parsing file`, HttpStatus.REQUEST_TIMEOUT);
      }
      throw new HttpException(`Error parsing file`, HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async getUserFilesFromWorksheet(worksheet: xlsx.WorkSheet): Promise<IFileUser[]> {
    this.validateFileHeaders(worksheet);

    const fileData = xlsx.utils.sheet_to_json(worksheet);
    const fileUsers: IFileUser[] = fileData.map((item: Partial<ICreateUserFile>) => ({
      user: item,
      errors: {},
    }));
    let row = 2;
    for (let i = 0; i < fileUsers.length; i++) {
      const fileUser = fileUsers[i];
      const errorDictionary = await this.validateFileValues(fileUser, fileUsers);
      fileUsers[i] = {
        row: row,
        ...fileUser,
        errors: errorDictionary,
      };
      row++;
    }
    return fileUsers;
  }

  private validateFileHeaders(worksheet: xlsx.WorkSheet) {
    const expectedFileUserFields: string[] = Object.values(FileUserMap);
    const receivedHeaders: any[] = [];
    for (const key in worksheet) {
      if (worksheet.hasOwnProperty(key)) {
        if (key.endsWith('1') && key.length === 2) {
          receivedHeaders.push(worksheet[key].v);
        }
      }
    }
    if (!isArrayContainEqual(expectedFileUserFields, receivedHeaders)) {
      throw new HttpException(
        {
          error: {
            file: {
              message: 'inivalidHeaders',
              receivedHeaders: receivedHeaders,
              expectedHeaders: expectedFileUserFields,
            },
          },
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }

  async validateFileValues(userFile: IFileUser, fileUsers: IFileUser[]): Promise<InvalidRows> {
    const schema = plainToClass(CreateUserFileDto, userFile.user);
    const errors = await validate(schema as Record<string, any>, {
      stopAtFirstError: false,
    });
    const SEPARATOR = '; ';
    const errorDictionary: InvalidRows = errors.reduce((result, error) => {
      const { property, constraints } = error;
      if (property && constraints) {
        result[property] = Object.values(constraints).join(SEPARATOR);
      }
      return result;
    }, {});
    const fields = ['email', 'permitCode', 'cpfCnpj'];

    // If has another user in DB with same email OR permitCode OR cpfCnpj
    if (userFile.user.email || userFile.user.codigo_permissionario || userFile.user.cpf) {
      const dbFoundUsers = await this.findMany({
        where: [...(userFile.user.email ? [{ email: userFile.user.email }] : []), ...(userFile.user.codigo_permissionario ? [{ permitCode: userFile.user.codigo_permissionario }] : []), ...(userFile.user.cpf ? [{ cpfCnpj: userFile.user.cpf }] : [])],
      });
      if (dbFoundUsers.length > 0) {
        for (const dbField of fields) {
          const dtoField = FileUserMap[dbField];
          if (dbFoundUsers.find((i) => i[dbField] === userFile.user[dtoField])) {
            if (!errorDictionary.hasOwnProperty(dtoField)) {
              errorDictionary[dtoField] = '';
            }
            if (errorDictionary[dtoField].length > 0) {
              errorDictionary[dtoField] += SEPARATOR;
            }
            errorDictionary[dtoField] += userUploadEnum.FIELD_EXISTS;
          }
        }
      }
    }

    // If has another user in upload with same email OR permitCode OR cpfCnpj
    const existingFileUser = fileUsers.filter((i) => i.user.email === userFile.user.email || i.user.codigo_permissionario === userFile.user.codigo_permissionario || i.user.cpf === userFile.user.cpf);
    if (existingFileUser.length > 1) {
      for (const dbField of fields) {
        const dtoField = FileUserMap[dbField];
        const existingFUserByField = existingFileUser.filter((i) => i.user[dbField] === userFile.user[dbField]);
        if (existingFUserByField.length > 1) {
          if (!errorDictionary.hasOwnProperty(dtoField)) {
            errorDictionary[dtoField] = '';
          }
          if (errorDictionary[dtoField].length > 0) {
            errorDictionary[dtoField] += SEPARATOR;
          }
          errorDictionary[dtoField] += userUploadEnum.DUPLICATED_FIELD;
        }
      }
    }

    return errorDictionary;
  }

  // #endregion

  /**
   * Get users where:
   * - status = USED who created login/password but didn't fill bank fields
   * - status = SENT who didn't create login/password
   * with no waiting for 15 days before resend
   */
  async getNotRegisteredUsers(): Promise<User[]> {
    return await this.usersRepository.getNotRegisteredUsers();
  }
}
