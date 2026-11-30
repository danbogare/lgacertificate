import { Router } from "express";
import { ISettingsController } from "../controllers/settings.controller";
import { IAuthMiddleware } from "../middlewares/auth.middleware";
import { validate } from "../middlewares/validation.middleware";
import { asyncHandler } from "../middlewares/async-handler.middleware";
import { updatePaymentSettingsSchema } from "../validators/settings.validator";

// Mounted at /api/v1/settings
export class SettingsRouter {
  private readonly router = Router();

  constructor(
    private readonly settingsController: ISettingsController,
    private readonly authMiddleware: IAuthMiddleware
  ) {
    this.initializeRoutes();
  }

  public getRouter(): Router {
    return this.router;
  }

  private initializeRoutes(): void {
    const requireAdmin = asyncHandler(this.authMiddleware.requireAdmin);

    // Public, so applicants can see what they will pay before checkout
    this.router.get("/fees", asyncHandler(this.settingsController.getFees));

    // Super admin only
    this.router.get("/payment", requireAdmin, asyncHandler(this.settingsController.getPaymentSettings));
    this.router.patch(
      "/payment",
      requireAdmin,
      validate(updatePaymentSettingsSchema),
      asyncHandler(this.settingsController.updatePaymentSettings)
    );
  }
}
