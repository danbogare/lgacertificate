import { Request, Response, NextFunction } from "express";
import multer from "multer";
import { AppError } from "../errors/error";
import { MAX_UPLOAD_SIZE_MB } from "./upload.middleware";

export class ErrorMiddleware {
  public handle = (error: any, _req: Request, res: Response, _next: NextFunction): void => {
    // Rejected uploads (too large, wrong field name) are the client's mistake, not a server failure
    if (error instanceof multer.MulterError) {
      res.status(400).json({ success: false, message: this.describeUploadError(error) });
      return;
    }

    const statusCode = error instanceof AppError ? error.statusCode : 500;

    if (statusCode >= 500) console.error(error);

    res.status(statusCode).json({
      success: false,
      message: error?.message || "Internal Server Error",
      ...(error instanceof AppError && error.code ? { code: error.code } : {}),
    });
  };

  private describeUploadError(error: multer.MulterError): string {
    switch (error.code) {
      case "LIMIT_FILE_SIZE":
        return `File is too large. The maximum size is ${MAX_UPLOAD_SIZE_MB}MB`;
      case "LIMIT_UNEXPECTED_FILE":
        return `Unexpected file field "${error.field}"`;
      default:
        return error.message;
    }
  }
}
