import * as Joi from "joi"

export const createReplySchema = Joi.object({
    content: Joi.string().max(255).allow(null),
    image: Joi.string().allow(null),
    thread: Joi.string().uuid().required(),
    author: Joi.number().required()
})

export const updateReplySchema = Joi.object({
    // Boleh kosong: balasan yang isinya hanya gambar itu sah.
    content: Joi.string().max(255).allow(null, "").optional(),
    image: Joi.string().allow().optional(),
    updated_at: Joi.date().default(new Date())
})