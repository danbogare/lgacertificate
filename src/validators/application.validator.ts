import Joi from "joi";
import { escapeHtml, rejectSpecialCharacters } from "./common.validator";
import { CheckoutMethod } from "../interfaces/payment.interface";

const plainText = () => Joi.string().trim().custom(rejectSpecialCharacters);
const address = () => Joi.string().trim().custom(escapeHtml);
const phoneNumber = () => Joi.string().length(11).pattern(/^\d{10,15}$/);

// State and LGA of origin are fixed by the server, so they are not accepted here. The passport and community head document come as files.
export const createApplicationSchema = Joi.object().keys({
  fullNames: plainText().required(),
  placeOfOrigin: plainText().required(),
  homeAddress: address().required(),
  residentialAddress: address().allow("").optional(),
  dateOfBirth: Joi.string().custom(rejectSpecialCharacters).required(),
  placeOfBirth: plainText().required(),
  fatherName: plainText().required(),
  fatherHomeAddress: address().required(),
  fatherPhone: phoneNumber().required(),
  motherName: plainText().required(),
  motherHomeAddress: address().allow("").optional(),
  motherMaidenName: plainText().required(),
  purpose: address().required(),
  phone: phoneNumber().required(),
  communityHeadName: plainText().allow("").optional(),
  communityHeadContact: phoneNumber().allow("").optional(),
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
