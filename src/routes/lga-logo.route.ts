import { Router } from "express";
import { ILgaLogoController } from "../controllers/lga-logo.controller";
import { IAuthMiddleware } from "../middlewares/auth.middleware";
import { asyncHandler } from "../middlewares/async-handler.middleware";
import { uploadLogoFile } from "../middlewares/upload.middleware";

// Mounted at /api/v1/lga-logo
export class LgaLogoRouter {
  private readonly router = Router();

  constructor(
    private readonly lgaLogoController: ILgaLogoController,
    private readonly authMiddleware: IAuthMiddleware
  ) {
    this.initializeRoutes();
  }

  public getRouter(): Router {
    return this.router;
  }

  private initializeRoutes(): void {
    const requireAdmin = asyncHandler(this.authMiddleware.requireAdmin);

    this.router.get("/:lga", asyncHandler(this.lgaLogoController.getLogo));
    this.router.put("/:lga", requireAdmin, uploadLogoFile, asyncHandler(this.lgaLogoController.saveLogo));
    this.router.delete("/:lga", requireAdmin, asyncHandler(this.lgaLogoController.deleteLogo));
  }
}
