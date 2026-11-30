import { Request, Response } from "express";
import { IPaymentSettingsService } from "../services/payment-settings.service";
import { IAdmin } from "../models/admin.model";
import { successResponse } from "../utils/response";
import { getAuditContext } from "../utils/request";

export interface ISettingsController {
  getFees: (req: Request, res: Response) => Promise<void>;
  getPaymentSettings: (req: Request, res: Response) => Promise<void>;
  updatePaymentSettings: (req: Request, res: Response) => Promise<void>;
}

export class SettingsController implements ISettingsController {
  constructor(private readonly paymentSettingsService: IPaymentSettingsService) {}

  public getFees = async (_req: Request, res: Response): Promise<void> => {
    const fees = await this.paymentSettingsService.getFees();

    successResponse(res, "fees retrieved successfully", { fees });
  };

  public getPaymentSettings = async (req: Request, res: Response): Promise<void> => {
    const result = await this.paymentSettingsService.getSettings(req.admin as IAdmin);

    successResponse(res, "payment settings retrieved successfully", result);
  };

  public updatePaymentSettings = async (req: Request, res: Response): Promise<void> => {
    const { applicationAmount, certificateAmount, platformFee, flutterwave, partner } = req.body;

    const result = await this.paymentSettingsService.updateSettings(
      req.admin as IAdmin,
      { applicationAmount, certificateAmount, platformFee, flutterwave, partner },
      getAuditContext(req)
    );

    successResponse(res, "payment settings updated successfully", result);
  };
}
