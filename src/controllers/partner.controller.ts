import { Request, Response } from "express";
import { IWebhookService } from "../services/webhook.service";
import { successResponse } from "../utils/response";

export interface IPartnerController {
  handleWebhookEvent: (req: Request, res: Response) => Promise<void>;
}

export class PartnerController implements IPartnerController {
  constructor(private readonly webhookService: IWebhookService) {}

  public handleWebhookEvent = async (req: Request, res: Response): Promise<void> => {
    await this.webhookService.processPartnerEvent(req.body);

    successResponse(res, "OK.", {});
  };
}
