import Joi from "joi";
import { escapeHtml, passwordRule, rejectSpecialCharacters } from "./common.validator";

export const createAdminSchema = Joi.object().keys({
  firstName: Joi.string().custom(rejectSpecialCharacters).required(),
  lastName: Joi.string().custom(rejectSpecialCharacters).required(),
  email: Joi.string().email().required(),
  position: Joi.string().custom(rejectSpecialCharacters).required(),
  staffID: Joi.string().custom(rejectSpecialCharacters).required(),
  lga: Joi.string().required(),
  phone: Joi.string().pattern(/^\d{10,15}$/).required(),
});

// Same fields as signup; at least one must be sent
export const updateAdminSchema = createAdminSchema
  .fork(Object.keys(createAdminSchema.describe().keys), (field) => field.optional())
  .min(1);

export const changePasswordSchema = Joi.object().keys({
  // Existing passwords may be shorter than the current rule, so only the new one is checked
  oldPassword: Joi.string().required(),
  newPassword: passwordRule,
  confirmNewPassword: Joi.string().valid(Joi.ref("newPassword")).required().messages({
    "any.only": "Confirm password does not match password",
  }),
});

// Officials replace their emailed password here, since login refuses to give them a token until they do
export const firstLoginPasswordSchema = changePasswordSchema.keys({
  email: Joi.string().email().required(),
});

export const rejectionReasonSchema = Joi.object().keys({
  rejectionReason: Joi.string().trim().min(10).custom(escapeHtml),
});
