import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BanksService } from 'src/banks/banks.service';
import { Bank } from 'src/banks/entities/bank.entity';
import { InviteStatus } from 'src/mail-history-statuses/entities/mail-history-status.entity';
import { InviteStatusEnum } from 'src/mail-history-statuses/mail-history-status.enum';
import { MailHistory } from 'src/mail-history/entities/mail-history.entity';
import { MailHistoryService } from 'src/mail-history/mail-history.service';
import { HttpStatusMessage } from 'src/utils/enums/http-status-message.enum';
import { PaginationOptions } from 'src/utils/types/pagination-options';
import { validateDTO } from 'src/utils/validation-utils';
import {
  Brackets,
  DeepPartial,
  EntityManager,
  FindManyOptions,
  FindOneOptions,
  FindOptionsWhere,
  ILike,
  In,
  Repository,
  SelectQueryBuilder,
  WhereExpressionBuilder,
} from 'typeorm';
import { UpdateUserRepositoryDto } from './dto/update-user-repository.dto';
import { UserRelationship } from './entities/user-relationship.entity';
import { UserPermitCodeHistory } from './entities/user-permit-code-history.entity';
import { User } from './entities/user.entity';
import { IFindUserPaginated } from './interfaces/find-user-paginated.interface';
import { Nullable } from 'src/utils/types/nullable.type';
import { RoleEnum } from 'src/roles/roles.enum';
import { InvalidRows } from 'src/utils/types/invalid-rows.type';

export enum userUploadEnum {
  DUPLICATED_FIELD = 'Campo duplicado no arquivo de upload',
  FIELD_EXISTS = 'Campo existe no banco de dados',
}

@Injectable()
export class UsersRepository {
  private logger: Logger = new Logger(UsersRepository.name, {
    timestamp: true,
  });

  constructor(
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    private mailHistoryService: MailHistoryService,
    private banksService: BanksService,
    private readonly entityManager: EntityManager,
  ) { }

  async findManyRegisteredUsers() {
    const validUsers = await this.usersRepository
      .createQueryBuilder('user')
      .where('user.roleId = :roleId', { roleId: RoleEnum.user })
      .andWhere('user.fullName IS NOT NULL')
      .andWhere('user.cpfCnpj IS NOT NULL')
      .andWhere('user.bankCode IS NOT NULL')
      .andWhere('user.bankAgency IS NOT NULL')
      .andWhere('user.bankAccount IS NOT NULL')
      .andWhere('user.bankAccountDigit IS NOT NULL')
      .andWhere("user.fullName != ''")
      .andWhere("user.cpfCnpj != ''")
      .andWhere("user.bankAgency != ''")
      .andWhere('LENGTH(TRIM(user.bankAccount)) >= 1')
      .andWhere('LENGTH(TRIM(user.bankAccount)) <= 12')
      /* *Ignore fields like "67" etc */
      .andWhere('LENGTH(TRIM(user.bankAccountDigit)) = 1')
      .getMany();
    await this.loadLazyRelations(validUsers)
    return validUsers;
  }

  /**
   * Save or update new user in database.
   * @returns created user.
   */
  async create(createProfileDto: DeepPartial<User>): Promise<User> {
    const now = new Date();
    const createdUser = await this.usersRepository.save(
      this.usersRepository.create({
        updatedAt: now,
        ...createProfileDto,
      }),
    );
    this.logger.log(`Usuário criado: ${createdUser.getLogInfo()}`);
    return createdUser;
  }

  // #region loadLazyRelations

  /**
   * Load data of lazy relations (not eager)
   */
  async loadLazyRelations(users: User[]) {
    await this.loadLazyAux_bank(users);
    await this.loadLazyAux_invite(users);
  }

  private async loadLazyAux_invite(users: User[]) {
    // Find
    const ids = users.map((i) => i.id);
    /** key: user.id */
    const mails = await this.mailHistoryService.find({
      user: { id: In(ids) },
    });

    // Set values
    for (const user of users) {
      const mailHistories = mails.filter((i) => i.user.id === user.id);
      const mailHistory = mailHistories?.[0] as MailHistory | undefined;
      user.mailHistories = mails.filter((i) => i.user.id === user.id);
      user.aux_inviteStatus = this.hasBankAccountWithoutPassword(user)
        ? new InviteStatus(InviteStatusEnum.prov)
        : mailHistory?.inviteStatus;
      user.inviteAt = mailHistory?.sentAt ?? null;
      user.aux_inviteHash = mailHistory?.hash;
    }
  }

  private hasBankAccountWithoutPassword(user: User): boolean {
    const roleId = user.role?.id;
    const isGuardadorOrPermissionario =
      roleId === RoleEnum.agentes || roleId === RoleEnum.user;
    if (!isGuardadorOrPermissionario) {
      return false;
    }

    const hasBankAccount =
      user.bankCode !== null &&
      user.bankCode !== undefined &&
      Boolean(user.bankAgency) &&
      Boolean(user.bankAccount) &&
      Boolean(user.bankAccountDigit);

    return hasBankAccount && !user.password;
  }

  private async loadLazyAux_bank(users: User[]) {
    // Find banks
    const bankCodes = users.reduce(
      (l, i) => (typeof i?.bankCode === 'number' ? [...l, i.bankCode] : l),
      [],
    );
    /** key: bank code */
    const bankMap: Record<number, Bank> = (
      await this.banksService.findMany({ code: In(bankCodes) })
    ).reduce((map, i) => ({ ...map, [i.code]: i }), {});

    // Set banks
    for (const user of users) {
      if (typeof user?.bankCode === 'number') {
        user.aux_bank = bankMap[user.bankCode];
      }
    }
  }

  // #endregion

  async findMany(options?: FindManyOptions<User>): Promise<User[]> {
    const users = await this.usersRepository.find(options);
    await this.loadLazyRelations(users);
    return users;
  }


  async findAgentUsersByStatus(statusId: number): Promise<User[]> {
    const users = await this.usersRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.role', 'role')
      .leftJoinAndSelect('user.status', 'status')
      .where('"user"."statusId" = :statusId', { statusId })
      .orderBy('"user"."fullName"', 'ASC')
      .getMany();
    await this.loadLazyRelations(users);
    return users;
  }

  async findManyByNormalizedCpf(cpf: string): Promise<User[]> {
    const users = await this.usersRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.role', 'role')
      .leftJoinAndSelect('user.status', 'status')
      .where(
        `regexp_replace(coalesce("user"."cpfCnpj", ''), '\\D', '', 'g') = :cpf`,
        { cpf },
      )
      .getMany();
    await this.loadLazyRelations(users);
    return users;
  }

  /** Usuário dono do e-mail (sem diferenciar maiúsculas de minúsculas), ou nulo. */
  async findOneByEmail(email: string): Promise<Nullable<User>> {
    return this.usersRepository
      .createQueryBuilder('user')
      .where('lower("user"."email") = :email', { email: String(email).trim().toLowerCase() })
      .getOne();
  }

  async findUserRelationship(userId: number, relatedUserId: number): Promise<Nullable<UserRelationship>> {
    return this.entityManager.getRepository(UserRelationship).findOne({
      where: {
        userId,
        relatedUserId,
      },
    });
  }

  async createUserRelationship(userId: number, relatedUserId: number): Promise<UserRelationship> {
    const relationshipRepository = this.entityManager.getRepository(UserRelationship);
    return relationshipRepository.save(
      relationshipRepository.create({
        userId,
        relatedUserId,
      }),
    );
  }

  // #region findManyWithPagination

  /**
   * Without `paginationOptions` returns the whole filtered list (the admin home and the
   * report filters still rely on that). With it, pages in the query itself (#1199).
   * Every filter, including the invite status, is part of the query, so a page is never
   * emptied by filtering afterwards and `total` is the size of the filtered set.
   */
  async findManyWithPagination(
    paginationOptions?: PaginationOptions,
    fields?: IFindUserPaginated,
  ): Promise<{ users: User[]; total: number }> {
    const { where, andWhere } = this.getFindUserPaginatedToWhere(fields);

    const query = this.usersRepository
      .createQueryBuilder('user')
      .where(
        new Brackets((qb) => {
          where(qb);
        }),
      )
      .andWhere(andWhere);
    this.applyInviteStatusFilter(query, fields?.inviteStatusName);
    // Sem ORDER BY a lista vinha na ordem física do Postgres e mudava após updates em massa/vacuum (#1198).
    query.orderBy('"user"."fullName"', 'ASC').addOrderBy('"user"."id"', 'ASC');
    if (paginationOptions) {
      query
        .offset((paginationOptions.page - 1) * paginationOptions.limit)
        .limit(paginationOptions.limit);
    }

    const [page, total] = await query.getManyAndCount();
    if (page.length === 0) {
      return { users: [], total };
    }
    // Reload through find() so the eager relations (role, status...) come along.
    const users = await this.usersRepository.find({
      where: {
        id: In(page.map((i) => i.id)),
      },
      order: { fullName: 'ASC', id: 'ASC' },
    });
    await this.loadLazyRelations(users);
    return { users, total };
  }

  /**
   * Same rules as `loadLazyAux_invite`, in SQL:
   * - `prov` (conta_bancaria_sem_senha): `hasBankAccountWithoutPassword`.
   * - other statuses: the user has at least one invite with that status.
   */
  private applyInviteStatusFilter(
    query: SelectQueryBuilder<User>,
    inviteStatusName?: string,
  ) {
    if (!inviteStatusName) {
      return;
    }
    const inviteStatusId = Number(InviteStatusEnum[inviteStatusName]);
    if (inviteStatusId === InviteStatusEnum.prov) {
      query.andWhere(
        `"user"."roleId" IN (:...provRoleIds)
        AND "user"."bankCode" IS NOT NULL
        AND COALESCE("user"."bankAgency", '') <> ''
        AND COALESCE("user"."bankAccount", '') <> ''
        AND COALESCE("user"."bankAccountDigit", '') <> ''
        AND ("user"."password" IS NULL OR "user"."password" = '')`,
        { provRoleIds: [RoleEnum.user, RoleEnum.agentes] },
      );
      return;
    }
    query.andWhere(
      `EXISTS (SELECT 1 FROM "invite" "inviteFilter" WHERE "inviteFilter"."userId" = "user"."id" AND "inviteFilter"."inviteStatusId" = :inviteStatusId)`,
      { inviteStatusId },
    );
  }

  private getFindUserPaginatedToWhere(fields?: IFindUserPaginated) {
    const isSgtuBlocked = fields?.isSgtuBlocked || fields?._anyField?.value;
    const andWhere = {
      ...(fields?.role
        ? {
          role: { id: fields.role.id },
        }
        : {}),
    } as FindOptionsWhere<User>;

    const where = (qb: WhereExpressionBuilder) => {
      const whereFields = [
        ...(fields?.permitCode || fields?._anyField?.value
          ? [
            {
              permitCode: ILike(
                `%${fields?.permitCode || fields?._anyField?.value}%`,
              ),
            },
          ]
          : []),

        ...(fields?.email || fields?._anyField?.value
          ? [{ email: ILike(`%${fields?.email || fields?._anyField?.value}%`) }]
          : []),

        ...(fields?.cpfCnpj || fields?._anyField?.value
          ? [
            {
              cpfCnpj: ILike(
                `%${fields?.cpfCnpj || fields?._anyField?.value}%`,
              ),
            },
          ]
          : []),

        ...(isSgtuBlocked === 'true' || isSgtuBlocked === 'false'
          ? [{ isSgtuBlocked: isSgtuBlocked === 'true' }]
          : []),

        ...(fields?.passValidatorId || fields?._anyField?.value
          ? [
            {
              passValidatorId: ILike(
                `%${fields?.passValidatorId || fields?._anyField?.value}%`,
              ),
            },
          ]
          : []),
      ] as FindOptionsWhere<User>[];

      if (fields?.name || fields?._anyField?.value) {
        const fieldName = fields?.name || fields?._anyField?.value;
        const qbWithWhere =
          whereFields.length > 0 ? qb.where(whereFields) : qb.where('1 = 0');

        return qbWithWhere
          .orWhere(
            'unaccent(UPPER("user"."fullName")) ILIKE unaccent(UPPER(:name))',
            { name: `%${fieldName}%` },
          )
          .orWhere(
            'unaccent(UPPER("user"."firstName")) ILIKE unaccent(UPPER(:name))',
            { name: `%${fieldName}%` },
          )
          .orWhere(
            'unaccent(UPPER("user"."lastName")) ILIKE unaccent(UPPER(:name))',
            { name: `%${fieldName}%` },
          );
      } else {
        return qb.where(whereFields);
      }
    };
    return {
      where: where,
      andWhere: andWhere,
    };
  }

  // #endregion

  async findOne(options: FindOneOptions<User>): Promise<Nullable<User>> {
    const user = await this.usersRepository.findOne(options);
    if (user) {
      await this.loadLazyRelations([user]);
    }
    return user;
  }

  /**
   * @param id Valid user ID
   * @param logContext Upper method who called this one
   * @param requestUser Who is updating this data. Used to log properly.
   * @returns Updated user
   */
  async update(
    id: number,
    dataToUpdate: DeepPartial<User>,
    logContext?: string,
    requestUser?: DeepPartial<User>,
  ): Promise<User> {
    const METHOD = `${logContext}->${this.update.name}`;
    const user = await this.getOne({ where: { id } });

    // Validate email, cpfCnpj etc before update
    const validationErrors = await validateDTO(UpdateUserRepositoryDto, {
      id: id,
      ...dataToUpdate,
    } as UpdateUserRepositoryDto, false);

    if (Object.keys(validationErrors).length > 0) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNPROCESSABLE_ENTITY,
          message: this.getUpdateValidationMessage(validationErrors),
          errors: validationErrors,
        },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    if (
      dataToUpdate.bankCode &&
      user.bankCode &&
      !this.isSameBankValue(dataToUpdate.bankCode, user.bankCode)
    ) {
      dataToUpdate.previousBankCode = user.bankCode;
    }

    if (this.hasBankDataChanged(user, dataToUpdate)) {
      dataToUpdate.bankDataUpdatedAt = new Date();
    }

    // If email is different, update invite email
    if (
      dataToUpdate.email &&
      user.mailHistories.length > 0 &&
      user.email !== dataToUpdate.email
    ) {
      await this.mailHistoryService.update(
        user.mailHistories[0].id,
        {
          email: dataToUpdate.email,
        },
        METHOD,
      );
    }
    if (
      'bankAccount' in dataToUpdate ||
      'bankCode' in dataToUpdate ||
      'bankAgency' in dataToUpdate
    ) {
      dataToUpdate.updatedAt = new Date();
    }
    // Update user
    dataToUpdate.password = await user.parseNewPassword(dataToUpdate.password);
    const permitCodeAntigo = this.permitCodeSubstituido(user, dataToUpdate);
    if (permitCodeAntigo && dataToUpdate.permitCode) {
      // O código novo não pode ser um código antigo de outro permissionário.
      const donoAntigo = await this.findByHistoricPermitCode(String(dataToUpdate.permitCode));
      if (donoAntigo && donoAntigo.id !== id) {
        throw new HttpException(
          {
            error: HttpStatusMessage.UNPROCESSABLE_ENTITY,
            message: 'permitCodeAlreadyUsedByOtherUser',
            errors: { permitCode: 'permitCodeAlreadyUsedByOtherUser' },
          },
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
    }
    await this.usersRepository.update(id, dataToUpdate);
    if (permitCodeAntigo) {
      await this.entityManager.insert(UserPermitCodeHistory, { userId: id, permitCode: permitCodeAntigo });
      this.logger.log(`Código de permissão do usuário ${id} alterado de ${permitCodeAntigo} para ${dataToUpdate.permitCode}`, 'update()');
    }
    const updatedUser = await this.getOne({ where: { id: id } });
    await this.loadLazyRelations([updatedUser]);

    // Log
    const logMsg =
      `Usuário ${id} atualizou os campos de ` +
      +`${user.getLogInfo()}: [ ${Object.keys(dataToUpdate)} ]`;
    this.logger.log(logMsg, 'update()');

    return updatedUser;
  }

  /** Código de permissão atual do usuário, quando o update o troca por outro. Senão, `undefined`. */
  private permitCodeSubstituido(user: User, dataToUpdate: DeepPartial<User>): string | undefined {
    if (!('permitCode' in dataToUpdate)) return undefined;
    const atual = String(user.permitCode ?? '').trim();
    const novo = String(dataToUpdate.permitCode ?? '').trim();
    return atual && atual !== novo ? atual : undefined;
  }

  /** O código tem ordens de pagamento que não são deste usuário? Um código que já foi dele não conta. */
  async permitCodeHasOthersPayments(userId: number, permitCode: string): Promise<boolean> {
    const [linha] = await this.entityManager.query(
      `SELECT NOT EXISTS (SELECT 1 FROM user_permit_code_history h WHERE h.user_id = $1::int AND h.permit_code = $2::varchar)
          AND (EXISTS (SELECT 1 FROM ordem_pagamento o
                        WHERE (o."idOperadora" = $2::varchar OR o."idConsorcio" = $2::varchar) AND o."userId" IS DISTINCT FROM $1::int)
            OR EXISTS (SELECT 1 FROM ordem_pagamento_unico u WHERE u."idOperadora" = $2::varchar)) AS "emUso"`,
      [userId, permitCode],
    );
    return linha?.emUso === true;
  }

  /** Histórico de códigos de permissão antigos do usuário, do mais recente para o mais antigo. */
  async findPermitCodeHistory(userId: number): Promise<UserPermitCodeHistory[]> {
    return this.entityManager.find(UserPermitCodeHistory, { where: { userId }, order: { createdAt: 'DESC', id: 'DESC' } });
  }

  /** Usuário dono de um código de permissão que já foi substituído (o mais recente da troca), ou `undefined`. */
  async findByHistoricPermitCode(permitCode: string): Promise<User | undefined> {
    const historico = await this.entityManager.findOne(UserPermitCodeHistory, {
      where: { permitCode: String(permitCode).trim() },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    if (!historico) return undefined;
    return (await this.usersRepository.findOne({ where: { id: historico.userId } })) ?? undefined;
  }

  private getUpdateValidationMessage(validationErrors: InvalidRows): string {
    if (validationErrors.email === 'emailAlreadyExists') {
      return 'emailAlreadyExists';
    }

    return 'Object failed passing through DTO';
  }

  /** True when any bank field sent in `dataToUpdate` differs from the stored value. */
  private hasBankDataChanged(user: User, dataToUpdate: DeepPartial<User>): boolean {
    const bankFields = ['bankCode', 'bankAgency', 'bankAccount', 'bankAccountDigit'] as const;
    return bankFields.some(
      (field) => field in dataToUpdate && !this.isSameBankValue(dataToUpdate[field], user[field]),
    );
  }

  /**
   * Bank values are compared as trimmed strings, so `104` equals `"104"` and
   * `null`, `undefined` and `""` are the same (empty).
   */
  private isSameBankValue(a: unknown, b: unknown): boolean {
    return String(a ?? '').trim() === String(b ?? '').trim();
  }

  /**
   * @throws `HttpException`
   */
  async getOne(options: FindOneOptions<User>): Promise<User> {
    const user = await this.findOne(options);
    if (!user) {
      throw new HttpException(
        {
          error: HttpStatusMessage.NOT_FOUND,
          details: {
            ...(!user && { user: 'userNotFound' }),
          },
        },
        HttpStatus.NOT_FOUND,
      );
    }
    return user;
  }

  /**
   * Get users where:
   * - status = USED who created login/password but didn't fill bank fields
   * - status = SENT who didn't create login/password
   * with no waiting for 15 days before resend
   */
  async getNotRegisteredUsers(): Promise<User[]> {
    const results: any[] = await this.entityManager.query(
      'SELECT U."fullName", u.email, u.phone, iv."name", i."sentAt", i."inviteStatusId", i."hash" ' +
      'FROM public."user" U inner join invite i on  U.id = i."userId" ' +
      'inner join invite_status iv on iv.id = i."inviteStatusId" ' +
      'where u."bankCode" is null ' +
      'and i."sentAt" <= now() - INTERVAL \'30 DAYS\' ' +
      'and "roleId" != 1 ' +
      'and i."inviteStatusId" != 2 ' +
      'order by U."fullName", i."sentAt" ',
    );
    const users: User[] = [];

    // From raw query add 'manually' fields and aux_columns
    for (const result of results) {
      users.push(
        new User({
          fullName: result.fullName,
          email: result.email,
          phone: result.phone,
          aux_inviteStatus: new InviteStatus(Number(result.inviteStatusId)),
          aux_inviteHash: result.hash,
        }),
      );
    }
    return users;
  }
}
