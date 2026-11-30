import { Request, Response } from "express";
import { ILgaLogoService } from "../services/lga-logo.service";
import { IAdmin } from "../models/admin.model";
import { pickUploadedFiles } from "../middlewares/upload.middleware";
import { successResponse } from "../utils/response";
import { getAuditContext } from "../utils/request";

export interface ILgaLogoController {
  getLogo: (req: Request, res: Response) => Promise<void>;
  saveLogo: (req: Request, res: Response) => Promise<void>;
  deleteLogo: (req: Request, res: Response) => Promise<void>;
}

export class LgaLogoController implements ILgaLogoController {
  constructor(private readonly lgaLogoService: ILgaLogoService) {}

  public getLogo = async (req: Request, res: Response): Promise<void> => {
    const result = await this.lgaLogoService.getLogo(req.params.lga as string);

    successResponse(res, "LGA logo retrieved successfully", result);
  };

  public saveLogo = async (req: Request, res: Response): Promise<void> => {
    const lga = req.params.lga as string;
    const { logo } = pickUploadedFiles(req.files, ["logo"] as const);

    const result = await this.lgaLogoService.saveLogo(req.admin as IAdmin, lga, logo, getAuditContext(req));

    successResponse(res, `Logo for ${lga} LGA saved successfully`, result);
  };

  public deleteLogo = async (req: Request, res: Response): Promise<void> => {
    const lga = req.params.lga as string;

    await this.lgaLogoService.deleteLogo(req.admin as IAdmin, lga, getAuditContext(req));

    successResponse(res, `Logo for ${lga} LGA deleted successfully`, {});
  };
}
