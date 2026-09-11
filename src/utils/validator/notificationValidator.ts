import * as Joi from "joi"

export const getNotificationsSchema = Joi.object({
    limit: Joi.number().integer().min(1).max(50).default(20),
    // id notifikasi terakhir di halaman sebelumnya (uuid v7, urut waktu).
    before: Joi.string().uuid(),
})
