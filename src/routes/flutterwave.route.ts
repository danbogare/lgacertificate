import { Router } from "express";
import { IFlutterwaveController } from "../controllers/flutterwave.controller";
import { IWebhookMiddleware } from "../middlewares/webhook.middleware";
import { IRequestDumpMiddleware } from "../middlewares/request-dump.middleware";
import { RequestProvider } from "../models/requestDump.model";
import { asyncHandler } from "../middlewares/async-handler.middleware";

// Mounted at /api/v1/flutterwave
export class FlutterwaveRouter {
  private readonly router = Router();

  constructor(
    private readonly flutterwaveController: IFlutterwaveController,
    private readonly webhookMiddleware: IWebhookMiddleware,
    private readonly requestDumpMiddleware: IRequestDumpMiddleware
  ) {
    this.initializeRoutes();
  }

  public getRouter(): Router {
    return this.router;
  }

  private initializeRoutes(): void {
    this.router.post(
      "/webhook",
      this.requestDumpMiddleware.recordInbound(RequestProvider.FLUTTERWAVE),
      this.webhookMiddleware.verifyFlutterwaveHash,
      asyncHandler(this.flutterwaveController.handleWebhookEvent)
    );
  }
}
