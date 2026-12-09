import Joi from "joi";
import { escapeHtml } from "./common.validator";
import { CheckoutMethod } from "../interfaces/payment.interface";

export const revocationReasonSchema = Joi.object().keys({
  revocationReason: Joi.string().min(10).custom(escapeHtml).optional(),
});

// Email the verification code goes to, and how it is paid for
export const verificationPaymentSchema = Joi.object().keys({
  email: Joi.string().email().required(),
  paymentMethod: Joi.string()
    .valid(...Object.values(CheckoutMethod))
    .required(),
});
