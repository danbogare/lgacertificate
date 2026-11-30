import { IAdmin } from "../models/admin.model";
import { AuditAction, AuditTargetType } from "../models/auditLog.model";
import { ILgaLogo } from "../models/lgaLogo.model";
import { ILgaLogoRepository } from "../repositories/lgaLogo.repository";
import { IAuditContext } from "../interfaces/audit.interface";
import { BadRequestError, ForbiddenError, NotFoundError } from "../errors/error";
import { isSuperAdmin } from "../utils/admin-scope";
import { HOME_STATE, isValidLga } from "../utils/states";
import { ICloudinaryService } from "./storage.service";
import { IAuditService } from "./audit.service";

const LOGO_MIME_TYPES = ["image/jpeg", "image/png", "image/jpg"];

export interface ILgaLogoView {
  lga: string;
  logo: string | null;
}

export interface ILgaLogoService {
  getLogo(lga: string): Promise<ILgaLogoView>;
  saveLogo(admin: IAdmin, lga: string, file: Express.Multer.File | undefined, context: IAuditContext): Promise<ILgaLogoView>;
  deleteLogo(admin: IAdmin, lga: string, context: IAuditContext): Promise<void>;
}

// Each LGA can have one logo, shown by the frontend and in emails about that LGA's applications
export class LgaLogoService implements ILgaLogoService {
  constructor(
    private readonly lgaLogoRepository: ILgaLogoRepository,
    private readonly storageService: ICloudinaryService,
    private readonly auditService: IAuditService
  ) {}

  // An LGA without a logo is normal, so it comes back as null rather than an error
  public async getLogo(lga: string): Promise<ILgaLogoView> {
    this.assertValidLga(lga);
    const logo = await this.lgaLogoRepository.findByLga(lga);
    return { lga, logo: logo?.logoUrl ?? null };
  }

  // Creates the logo or replaces the current one
  public async saveLogo(
    admin: IAdmin,
    lga: string,
    file: Express.Multer.File | undefined,
    context: IAuditContext
  ): Promise<ILgaLogoView> {
    this.assertValidLga(lga);
    this.assertCanManage(admin, lga);
    if (!file) throw new BadRequestError("logo is required");
    if (!LOGO_MIME_TYPES.includes(file.mimetype)) throw new BadRequestError("logo must be a JPG or PNG image");

    const existing = await this.lgaLogoRepository.findByLga(lga);

    // Upload and save before removing the old file, so a failure never leaves the LGA without a logo
    const uploaded = await this.storageService.upload(file.buffer, "lga-logo", "image");
    const saved = await this.lgaLogoRepository.upsertByLga(lga, {
      logoUrl: uploaded.secureUrl,
      logoPublicId: uploaded.publicId,
      updatedBy: admin._id as any,
    });
    if (existing) await this.removeStoredFile(existing);

    await this.recordChange(admin, AuditAction.LGA_LOGO_UPDATED, saved, context, { replaced: !!existing });

    return { lga, logo: saved.logoUrl };
  }

  public async deleteLogo(admin: IAdmin, lga: string, context: IAuditContext): Promise<void> {
    this.assertValidLga(lga);
    this.assertCanManage(admin, lga);

    const logo = await this.lgaLogoRepository.findByLga(lga);
    if (!logo) throw new NotFoundError("No logo uploaded for this LGA");

    await this.lgaLogoRepository.deleteByLga(lga);
    await this.removeStoredFile(logo);

    await this.recordChange(admin, AuditAction.LGA_LOGO_DELETED, logo, context);
  }

  private assertValidLga(lga: string): void {
    if (!isValidLga(HOME_STATE, lga)) throw new BadRequestError("Invalid LGA for Ogun state");
  }

  // The super admin manages every LGA; officials only their own
  private assertCanManage(admin: IAdmin, lga: string): void {
    if (!isSuperAdmin(admin) && admin.lga !== lga) {
      throw new ForbiddenError("officials can only manage the logo of their own LGA");
    }
  }

  // The record is already updated, so a leftover file in storage is only logged
  private async removeStoredFile(logo: ILgaLogo): Promise<void> {
    try {
      await this.storageService.delete(logo.logoPublicId, "image");
    } catch (error) {
      console.error(`Failed to delete old logo ${logo.logoPublicId} for ${logo.lga} from storage:`, error);
    }
  }

  private async recordChange(
    admin: IAdmin,
    action: AuditAction,
    logo: ILgaLogo,
    context: IAuditContext,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    await this.auditService.record(
      {
        admin: admin._id as any,
        action,
        target: { type: AuditTargetType.LGA_LOGO, id: logo._id as any },
        details: { lga: logo.lga, ...details },
      },
      context
    );
  }
}
