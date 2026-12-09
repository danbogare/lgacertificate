import Joi from "joi";
import { rejectSpecialCharacters } from "./common.validator";

export const createSignatorySchema = Joi.object().keys({
  lga: Joi.string().required(),
  // Names are optional; the signatures are what appear on certificates
  chairmanName: Joi.string().trim().allow("").custom(rejectSpecialCharacters),
  secretaryName: Joi.string().trim().allow("").custom(rejectSpecialCharacters),
});
