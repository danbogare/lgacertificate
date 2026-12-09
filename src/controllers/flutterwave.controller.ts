import { Request, Response } from "express";
import { IWebhookService } from "../services/webhook.service";
import { successResponse } from "../utils/response";

export interface IFlutterwaveController {
  handleWebhookEvent: (req: Request, res: Response) => Promise<void>;
}

export class FlutterwaveController implements IFlutterwaveController {
  constructor(private readonly webhookService: IWebhookService) {}

  public handleWebhookEvent = async (req: Request, res: Response): Promise<void> => {
    await this.webhookService.processFlutterwaveEvent(req.body);

    successResponse(res, "OK.", {});
  };
}
