import mongoose, { FilterQuery } from "mongoose";
import { AdminRole, IAdmin } from "../models/admin.model";
import { IAdminRepository } from "../repositories/admin.repository";
import { ICryptoService } from "./crypto.service";
import { IMailService } from "./mail.service";
import { IAuditService } from "./audit.service";
import { IAdminListQuery, ICreateAdminPayload } from "../interfaces/admin.interface";
import { IAuditContext } from "../interfaces/audit.interface";
import { AuditAction, AuditTargetType } from "../models/auditLog.model";
import {
  BadRequestError,
  InvalidCredentialError,
  InvalidOTPError,
  NotFoundError,
  PasswordChangeRequiredError,
  TooManyRequestsError,
  UnauthorizedError,
} from "../errors/error";
import { isOtpExpired, isWithinResendCooldown, otpExpiryDate } from "../utils/otp";
import { HOME_STATE, isValidLga } from "../utils/states";
import { isSuperAdmin } from "../utils/admin-scope";

export interface IAdminLoginResult {
  token: string;
  admin: Record<string, unknown>;
}

export interface IPaginatedAdmins {
  total: number;
  page: number;
  limit: number;
  data: IAdmin[];
}

export interface IAdminService {
  createAdmin(superAdmin: IAdmin, payload: ICreateAdminPayload, context: IAuditContext): Promise<IAdmin>;
  login(email: string, password: string, context: IAuditContext): Promise<IAdminLoginResult>;
  forgotPassword(email: string, context: IAuditContext): Promise<IAdmin>;
  resendOTP(email: string, context: IAuditContext): Promise<IAdmin>;
  resetPassword(email: string, otp: string, password: string, context: IAuditContext): Promise<void>;
  changePassword(admin: IAdmin, oldPassword: string, newPassword: string, context: IAuditContext): Promise<IAdmin>;
  changeFirstLoginPassword(
    email: string,
    oldPassword: string,
    newPassword: string,
    context: IAuditContext
  ): Promise<IAdmin>;
  listAdmins(superAdmin: IAdmin, query: IAdminListQuery): Promise<IPaginatedAdmins>;
  updateAdmin(
    superAdmin: IAdmin,
    adminId: string,
    payload: Partial<ICreateAdminPayload>,
    context: IAuditContext
  ): Promise<Record<string, unknown>>;
  deleteAdmin(superAdmin: IAdmin, adminId: string, context: IAuditContext): Promise<void>;
}

const MAX_ADMINS_PER_PAGE = 100;

const withoutSecrets = (admin: IAdmin): Record<string, unknown> => {
  const { password: _password, resetPasswordExpire, resetPasswordOTP, ...adminObj } = admin.toObject();
  return adminObj;
};

export class AdminService implements IAdminService {
  constructor(
    private readonly adminRepository: IAdminRepository,
    private readonly cryptoService: ICryptoService,
    private readonly mailService: IMailService,
    private readonly auditService: IAuditService
  ) {}

  // Only the super admin can onboard officials, and only for Ogun LGAs
  public async createAdmin(superAdmin: IAdmin, payload: ICreateAdminPayload, context: IAuditContext): Promise<IAdmin> {
    if (!isSuperAdmin(superAdmin)) throw new UnauthorizedError();

    if (!isValidLga(HOME_STATE, payload.lga)) throw new BadRequestError("Invalid LGA for the selected state");

    await this.assertEmailAvailable(payload.email);

    const password = this.cryptoService.generateRandomPassword();

    const admin = await this.adminRepository.create({
      firstName: payload.firstName,
      lastName: payload.lastName,
      email: payload.email,
      position: payload.position,
      staffID: payload.staffID,
      stateOfOrigin: HOME_STATE,
      lga: payload.lga,
      phone: payload.phone,
      password: await this.cryptoService.hash(password),
    });

    this.mailService.sendAdminInviteEmail(payload.email, `${payload.firstName} ${payload.lastName}`, password);

    await this.auditService.record(
      {
        admin: superAdmin._id as any,
        action: AuditAction.ADMIN_CREATED,
        target: { type: AuditTargetType.ADMIN, id: admin._id },
        details: { email: payload.email, lga: payload.lga, position: payload.position },
      },
      context
    );

    return admin;
  }

  public async login(email: string, password: string, context: IAuditContext): Promise<IAdminLoginResult> {
    const admin = await this.adminRepository.findByEmail(email);
    if (!admin) throw new InvalidCredentialError();

    const isMatch = await this.cryptoService.compareHash(password, admin.password);
    if (!isMatch) {
      await this.auditService.record({ admin: admin._id as any, action: AuditAction.LOGIN_FAILED }, context);
      throw new InvalidCredentialError();
    }

    // Checked only after the password matches, so it never reveals which emails have accounts
    if (admin.mustResetPassword) throw new PasswordChangeRequiredError();

    const token = this.cryptoService.generateToken({
      id: String(admin._id),
      email: admin.email,
      state: admin.stateOfOrigin,
      lga: admin.lga,
    });

    await this.auditService.record({ admin: admin._id as any, action: AuditAction.LOGIN }, context);

    return { token, admin: withoutSecrets(admin) };
  }

  public async forgotPassword(email: string, context: IAuditContext): Promise<IAdmin> {
    const admin = await this.adminRepository.findByEmail(email);
    if (!admin) throw new NotFoundError("invalid Credentials");

    await this.sendPasswordResetOtp(admin);
    await this.auditService.record({ admin: admin._id as any, action: AuditAction.PASSWORD_RESET_REQUESTED }, context);
    return admin;
  }

  public async resendOTP(email: string, context: IAuditContext): Promise<IAdmin> {
    const admin = await this.adminRepository.findByEmail(email);
    if (!admin) throw new NotFoundError("User not found");

    await this.sendPasswordResetOtp(admin);
    await this.auditService.record({ admin: admin._id as any, action: AuditAction.PASSWORD_RESET_OTP_RESENT }, context);
    return admin;
  }

  public async resetPassword(email: string, otp: string, password: string, context: IAuditContext): Promise<void> {
    const admin = await this.adminRepository.findByEmail(email);
    if (!admin) throw new NotFoundError("Invalid credentials");

    if (!admin.resetPasswordOTP || isOtpExpired(admin.resetPasswordExpire)) throw new InvalidOTPError();

    const isOTPMatch = await this.cryptoService.compareHash(otp, admin.resetPasswordOTP);

    // A wrong guess burns the OTP so officials' accounts can't be brute-forced
    admin.resetPasswordOTP = undefined;
    admin.resetPasswordExpire = undefined;

    if (!isOTPMatch) {
      await this.adminRepository.save(admin);
      await this.auditService.record({ admin: admin._id as any, action: AuditAction.PASSWORD_RESET_FAILED }, context);
      throw new InvalidOTPError();
    }

    admin.password = await this.cryptoService.hash(password);
    admin.mustResetPassword = false;
    await this.adminRepository.save(admin);
    await this.auditService.record({ admin: admin._id as any, action: AuditAction.PASSWORD_RESET }, context);
  }

  public async changePassword(
    admin: IAdmin,
    oldPassword: string,
    newPassword: string,
    context: IAuditContext
  ): Promise<IAdmin> {
    const isMatch = await this.cryptoService.compareHash(oldPassword, admin.password);
    if (!isMatch) throw new BadRequestError("Old password does not match");

    admin.password = await this.cryptoService.hash(newPassword);
    admin.mustResetPassword = false;
    const saved = await this.adminRepository.save(admin);

    await this.auditService.record({ admin: admin._id as any, action: AuditAction.PASSWORD_CHANGED }, context);
    return saved;
  }

  public async changeFirstLoginPassword(
    email: string,
    oldPassword: string,
    newPassword: string,
    context: IAuditContext
  ): Promise<IAdmin> {
    const admin = await this.adminRepository.findByEmail(email);
    if (!admin) throw new InvalidCredentialError();

    const isMatch = await this.cryptoService.compareHash(oldPassword, admin.password);
    if (!isMatch) {
      await this.auditService.record({ admin: admin._id as any, action: AuditAction.LOGIN_FAILED }, context);
      throw new InvalidCredentialError();
    }

    // Officials who already set their own password use the authenticated change-password route
    if (!admin.mustResetPassword) throw new BadRequestError("Password has already been changed. Please log in");

    return await this.changePassword(admin, oldPassword, newPassword, context);
  }

  // Lists LGA officials only; the super admin account is not managed here
  public async listAdmins(superAdmin: IAdmin, query: IAdminListQuery): Promise<IPaginatedAdmins> {
    if (!isSuperAdmin(superAdmin)) throw new UnauthorizedError();

    const page = Math.max(Number(query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(query.limit) || 10, 1), MAX_ADMINS_PER_PAGE);

    const filter: FilterQuery<IAdmin> = { role: AdminRole.ADMIN };
    if (query.lga) {
      if (!isValidLga(HOME_STATE, query.lga)) throw new BadRequestError("Invalid LGA for the selected state");
      filter.lga = query.lga;
    }

    const [admins, total] = await Promise.all([
      this.adminRepository.find(filter, (page - 1) * limit, limit),
      this.adminRepository.count(filter),
    ]);

    return { total, page, limit, data: admins };
  }

  public async updateAdmin(
    superAdmin: IAdmin,
    adminId: string,
    payload: Partial<ICreateAdminPayload>,
    context: IAuditContext
  ): Promise<Record<string, unknown>> {
    const admin = await this.findManagedAdmin(superAdmin, adminId);

    if (payload.lga && !isValidLga(HOME_STATE, payload.lga)) {
      throw new BadRequestError("Invalid LGA for the selected state");
    }
    if (payload.email && payload.email.trim().toLowerCase() !== admin.email) {
      await this.assertEmailAvailable(payload.email);
    }

    // Only the signup fields can change; ones left out keep their saved values
    const changes = Object.fromEntries(
      Object.entries({
        firstName: payload.firstName,
        lastName: payload.lastName,
        email: payload.email,
        position: payload.position,
        staffID: payload.staffID,
        lga: payload.lga,
        phone: payload.phone,
      }).filter(([, value]) => value !== undefined)
    );
    const previous = Object.fromEntries(Object.keys(changes).map((field) => [field, admin.get(field)]));

    admin.set(changes);
    const saved = await this.adminRepository.save(admin);

    await this.auditService.record(
      {
        admin: superAdmin._id as any,
        action: AuditAction.ADMIN_UPDATED,
        target: { type: AuditTargetType.ADMIN, id: admin._id },
        details: { previous, changes },
      },
      context
    );

    return withoutSecrets(saved);
  }

  // Soft delete: the official can no longer sign in, and any token they hold stops working at once
  public async deleteAdmin(superAdmin: IAdmin, adminId: string, context: IAuditContext): Promise<void> {
    const admin = await this.findManagedAdmin(superAdmin, adminId);

    admin.deletedAt = new Date();
    admin.resetPasswordOTP = undefined;
    admin.resetPasswordExpire = undefined;
    await this.adminRepository.save(admin);

    await this.auditService.record(
      {
        admin: superAdmin._id as any,
        action: AuditAction.ADMIN_DELETED,
        target: { type: AuditTargetType.ADMIN, id: admin._id },
        details: { email: admin.email, lga: admin.lga, staffID: admin.staffID },
      },
      context
    );
  }

  private async findManagedAdmin(superAdmin: IAdmin, adminId: string): Promise<IAdmin> {
    if (!isSuperAdmin(superAdmin)) throw new UnauthorizedError();
    if (!mongoose.isValidObjectId(adminId)) throw new BadRequestError("Invalid admin id");

    const admin = await this.adminRepository.findById(adminId);
    if (!admin || admin.role !== AdminRole.ADMIN) throw new NotFoundError("Official not found");
    return admin;
  }

  // Removed officials keep their email, so it can't be given to a new account
  private async assertEmailAvailable(email: string): Promise<void> {
    const existing = await this.adminRepository.findByEmailIncludingDeleted(email);
    if (!existing) return;
    throw new BadRequestError(
      existing.deletedAt ? "This email belongs to a removed official" : "Official already registered"
    );
  }

  private async sendPasswordResetOtp(admin: IAdmin): Promise<void> {
    if (isWithinResendCooldown(admin.resetPasswordExpire)) throw new TooManyRequestsError();

    const otp = this.cryptoService.generateOTP();
    admin.resetPasswordOTP = await this.cryptoService.hash(otp);
    admin.resetPasswordExpire = otpExpiryDate();
    await this.adminRepository.save(admin);

    this.mailService.sendForgotPasswordEmail(admin.email, otp, admin.firstName);
  }
}
