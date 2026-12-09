import { Router } from "express";
import { ITransactionController } from "../controllers/transaction.controller";
import { IAuthMiddleware } from "../middlewares/auth.middleware";
import { asyncHandler } from "../middlewares/async-handler.middleware";

// Mounted at /api/v1/transaction
export class TransactionRouter {
  private readonly router = Router();

  constructor(
    private readonly transactionController: ITransactionController,
    private readonly authMiddleware: IAuthMiddleware
  ) {
    this.initializeRoutes();
  }

  public getRouter(): Router {
    return this.router;
  }

  private initializeRoutes(): void {
    // ?source=application|certificate; works for both online and transfer payments
    this.router.get(
      "/:sourceId",
      asyncHandler(this.authMiddleware.requireUser),
      asyncHandler(this.transactionController.getPaymentStatus)
    );
  }
}
