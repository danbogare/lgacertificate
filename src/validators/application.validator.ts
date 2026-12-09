import Joi from "joi";
import { escapeHtml, rejectSpecialCharacters } from "./common.validator";
import { CheckoutMethod } from "../interfaces/payment.interface";

// State and LGA of origin are fixed by the server, so they are not accepted here
export const createApplicationSchema = Joi.object().keys({
  fullNames: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  fatherNames: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  dateOfBirth: Joi.string().custom(rejectSpecialCharacters).required(),
  motherNames: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  nativeTown: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  nativePoliticalWard: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  nativePollingUnit: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  communityHead: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  communityHeadContact: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  village: Joi.string().trim().custom(rejectSpecialCharacters).required(),
  nin: Joi.string().length(11).pattern(/^\d{10,15}$/).optional(),
  currentAddress: Joi.string().trim().custom(escapeHtml).required(),
});

// Same fields as create, but only the ones being changed need to be sent
export const updateApplicationSchema = createApplicationSchema.fork(
  Object.keys(createApplicationSchema.describe().keys),
  (field) => field.optional()
);

export const applicationPaymentSchema = Joi.object().keys({
  paymentMethod: Joi.string()
    .valid(...Object.values(CheckoutMethod))
    .required(),
});
