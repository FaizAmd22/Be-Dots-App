import * as Joi from "joi"

export const createConversationSchema = Joi.object({
    participantIds: Joi.array().items(Joi.number().required()).min(1).required().messages({
        "array.min": "Pilih minimal satu orang untuk diajak chat!"
    }),
    // Wajib kalau pesertanya lebih dari satu (grup); dicek lagi di service.
    name: Joi.string().max(100).allow(null, "")
})

export const deleteMessagesSchema = Joi.object({
    messageIds: Joi.array().items(Joi.number().required()).min(1).required(),
    // "me" = disembunyikan untuk diri sendiri, "everyone" = dihapus permanen.
    scope: Joi.string().valid("me", "everyone").required()
})

export const forwardMessagesSchema = Joi.object({
    messageIds: Joi.array().items(Joi.number().required()).min(1).required(),
    conversationIds: Joi.array().items(Joi.number()).default([]),
    userIds: Joi.array().items(Joi.number()).default([])
}).custom((value, helpers) => {
    if (!value.conversationIds.length && !value.userIds.length) {
        return helpers.message({ custom: "Pilih minimal satu tujuan!" } as any);
    }
    return value;
})

export const createMessageSchema = Joi.object({
    content: Joi.string().max(1000).allow(null, ""),
    image: Joi.string().allow(null, ""),
    // Dibuat klien untuk mencocokkan pesan optimistic dengan pesan asli.
    client_id: Joi.string().max(64).allow(null, "")
})
